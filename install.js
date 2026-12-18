const CURRENT_VERSION = "1.7.202612181330"; // 当前版本号，置于顶部方便随时修改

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
      if (request.method === "DELETE") return handleClearAutoDeployRules(env);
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
const DEFAULT_MAX_DEPLOY_RECORDS = 200;

// ==================== 自动运行 Cron 表达式转换与 Cloudflare 写入 ====================
function normalizeWorkerCronConfig(cronCfg) {
  if (!cronCfg || typeof cronCfg !== "object") {
    return { enabled: false, value: "", unit: "minute" };
  }
  const allowedUnits = ["minute", "hour", "day", "week", "month", "year"];
  const unit = allowedUnits.includes(cronCfg.unit) ? cronCfg.unit : "minute";
  const rawVal = String(cronCfg.value ?? "").trim();
  return {
    enabled: cronCfg.enabled === true,
    value: rawVal,
    unit
  };
}

function buildCloudflareCronExpression(cronCfg) {
  const cfg = normalizeWorkerCronConfig(cronCfg);
  if (!cfg.enabled || !cfg.value) return "";
  const num = parseInt(cfg.value, 10);
  if (isNaN(num) || num <= 0) return "";

  switch (cfg.unit) {
    case "minute": {
      if (num >= 60) {
        const hrs = Math.max(1, Math.min(23, Math.floor(num / 60)));
        return `0 */${hrs} * * *`;
      }
      return `*/${num} * * * *`;
    }
    case "hour": {
      const hrs = Math.min(23, num);
      return `0 */${hrs} * * *`;
    }
    case "day": {
      const days = Math.min(31, num);
      return days === 1 ? "0 0 * * *" : `0 0 */${days} * *`;
    }
    case "week": {
      if (num === 1) return "0 0 * * 1";
      const approxDays = Math.min(28, num * 7);
      return `0 0 */${approxDays} * *`;
    }
    case "month": {
      const months = Math.min(12, num);
      return months === 1 ? "0 0 1 * *" : `0 0 1 */${months} *`;
    }
    case "year": {
      return "0 0 1 1 *";
    }
    default:
      return "";
  }
}

async function applyWorkerCronTrigger(accountId, headers, workerName, cronCfg, log) {
  const cfg = normalizeWorkerCronConfig(cronCfg);
  if (!cfg.enabled || !cfg.value) return;
  const cronExpr = buildCloudflareCronExpression(cfg);
  if (!cronExpr) {
    log(`[警告] 自动运行频率参数无效 (${cfg.value} ${cfg.unit})，跳过写入 Cron 触发器`);
    return;
  }

  const unitLabelMap = { minute: "分钟", hour: "小时", day: "天", week: "周", month: "月", year: "年" };
  log(`[自动运行] 正在为 Worker [${workerName}] 写入 Cron 触发器: 每 ${cfg.value} ${unitLabelMap[cfg.unit] || cfg.unit} (${cronExpr})...`);

  try {
    let existingCrons = [];
    const getRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}/schedules`,
      { headers },
      15000
    );
    if (getRes.ok) {
      const getData = await getRes.json();
      if (getData.success && Array.isArray(getData.result?.schedules)) {
        existingCrons = getData.result.schedules.map(s => s.cron).filter(Boolean);
      }
    }

    const merged = Array.from(new Set([...existingCrons, cronExpr]));
    const putPayload = merged.map(c => ({ cron: c }));
    const putRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}/schedules`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify(putPayload)
      },
      15000
    );
    const putData = await putRes.json();
    if (putData.success) {
      log(`[成功] Worker 自动运行 Cron 触发器已写入: ${merged.join(", ")}`);
    } else {
      log(`[警告] 写入 Worker Cron 触发器失败: ${JSON.stringify(putData.errors)}`);
    }
  } catch (err) {
    log(`[警告] 写入 Worker Cron 触发器异常: ${err.message}`);
  }
}

// ==================== 工具函数 ====================
function formatBeijingTime(date = new Date()) {
  const d = new Date(date.getTime() + 8 * 3600000);
  const pad = n => n.toString().padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function base64ToArrayBuffer(base64) {
  const clean = String(base64 || "").replace(/^data:.*;base64,/, "").replace(/\s+/g, "");
  const binary = atob(clean);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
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

async function handleClearAutoDeployRules(env) {
  try {
    const autoData = await getAutoDeployData(env);
    autoData.tasks = [];
    await saveAutoDeployData(env, autoData);
    return new Response(JSON.stringify({
      success: true,
      tasks: [],
      enabled: autoData.enabled,
      intervalMinutes: autoData.intervalMinutes
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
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
      const cronTrigger = task.type === "worker"
        ? normalizeWorkerCronConfig(task.cronTrigger || (latestProj ? latestProj.cronTrigger : null))
        : null;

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
          kvs,
          cronTrigger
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
    const [records, storedData] = await Promise.all([
      getDeployRecords(env),
      getStoredData(env)
    ]);
    const maxLimit = Number.isInteger(storedData.maxDeployRecords)
      ? storedData.maxDeployRecords
      : DEFAULT_MAX_DEPLOY_RECORDS;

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
    if (maxLimit > 0 && records.length > maxLimit) {
      records.length = maxLimit;
    }
    await env.KV.put(DEPLOY_RECORDS_KEY, JSON.stringify(records));
  } catch (e) {
    console.error("保存部署记录失败:", e);
  }
}

async function handleGetRecords(env) {
  const [records, storedData] = await Promise.all([
    getDeployRecords(env),
    getStoredData(env)
  ]);
  return new Response(JSON.stringify({
    success: true,
    records,
    defaultRecordPageSize: storedData.defaultRecordPageSize || 20,
    maxDeployRecords: Number.isInteger(storedData.maxDeployRecords) ? storedData.maxDeployRecords : DEFAULT_MAX_DEPLOY_RECORDS
  }), { headers: { "Content-Type": "application/json" } });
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
    const parsedMaxRec = parseInt(parsed.maxDeployRecords, 10);
    const maxDeployRecords = (!isNaN(parsedMaxRec) && parsedMaxRec >= 0) ? parsedMaxRec : DEFAULT_MAX_DEPLOY_RECORDS;
    const allowedPageSizes = [10, 20, 50, 100, "all"];
    const rawPageSize = parsed.defaultRecordPageSize === "all" ? "all" : parseInt(parsed.defaultRecordPageSize, 10);
    const defaultRecordPageSize = allowedPageSizes.includes(rawPageSize) ? rawPageSize : 20;

    return {
      accounts,
      workerProjects,
      pageProjects,
      projectGroups,
      defaultPrefix: activePrefix,
      prefixes,
      maxDeployRecords,
      defaultRecordPageSize
    };
  } catch {
    return {
      accounts: [],
      workerProjects: [],
      pageProjects: [],
      projectGroups: [],
      defaultPrefix: "",
      prefixes: [],
      maxDeployRecords: DEFAULT_MAX_DEPLOY_RECORDS,
      defaultRecordPageSize: 20
    };
  }
}

// ==================== Worker 部署核心 ====================
async function deployWorkerCore(accountId, apiToken, kvName, workerName, codeUrl, kvAction = 'keep', envs = [], kvBinding = '', customDomain = '', cfDomain = false, kvs = [], cronTrigger = null, directCode = null) {
  const logs = [];
  const log = (msg) => logs.push(msg);
  let resolvedCfDomain = "";
  const newlyBoundCustomDomains = [];
  const kvItemsMap = new Map();
  const envItemsMap = new Map();
  const kvConfigs = normalizeKvConfigs(kvs, kvName, kvAction, kvBinding);
  const targetDomains = parseCustomDomainsInput(customDomain);
  const hasDirectCode = typeof directCode === "string" && directCode.trim().length > 0;

  try {
    if (!hasDirectCode && (!codeUrl || codeUrl.trim() === "" || codeUrl.trim() === "default")) codeUrl = DEFAULT_WORKER_CODE_URL;
    if (!accountId || !apiToken || !workerName) {
      return { success: false, error: "缺少必填参数", logs: ["ERR: 缺少必填参数"], status: 400, resolvedSourceUrl: codeUrl, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
    }

    const headers = { "Authorization": `Bearer ${apiToken}`, "Content-Type": "application/json" };
    let workerCode;
    if (hasDirectCode) {
      workerCode = directCode;
      log(`[1/4] 使用直接输入/本地文件代码 (${codeUrl || "直接输入"}, ${workerCode.length} 字节)`);
    } else {
      log(`[1/4] 拉取代码: ${codeUrl}`);
      const res = await fetchWithTimeout(codeUrl, {}, 15000);
      if (!res.ok) throw new Error(`拉取代码失败: HTTP ${res.status}`);
      workerCode = await res.text();
    }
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

    if (cronTrigger && cronTrigger.enabled === true && String(cronTrigger.value || "").trim() !== "") {
      await applyWorkerCronTrigger(accountId, headers, workerName, cronTrigger, log);
    }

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
async function deployPagesCore(accountId, apiToken, kvName, projectName, zipUrl, kvAction = 'keep', envs = [], kvBinding = '', kvs = [], customDomain = '', directZipBuf = null) {
  const logs = [];
  const log = (msg) => logs.push(msg);
  let actualDomain = `${projectName}.pages.dev`;
  let projectDomainsList = [];
  let trackedKvItems = [];
  let trackedEnvItems = [];
  const newlyBoundCustomDomains = [];
  const kvConfigs = normalizeKvConfigs(kvs, kvName, kvAction, kvBinding);
  const targetDomains = parseCustomDomainsInput(customDomain);
  const hasDirectZip = directZipBuf && directZipBuf.byteLength > 0;

  try {
    if (!hasDirectZip && (!zipUrl || zipUrl.trim() === "" || zipUrl.trim() === "default")) zipUrl = DEFAULT_PAGES_ZIP_URL;
    if (!accountId || !apiToken || !projectName) {
      return { success: false, error: "缺少参数", logs: ["ERR: 缺少参数"], status: 400, resolvedSourceUrl: zipUrl, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
    }

    const headers = { "Authorization": `Bearer ${apiToken}`, "Content-Type": "application/json" };
    let zipBuf;
    if (hasDirectZip) {
      zipBuf = directZipBuf;
      log(`[1/6] 读取本地 ZIP 文件 (${zipUrl || "本地上传"}, ${(zipBuf.byteLength / 1024).toFixed(1)} KB)`);
    } else {
      log(`[1/6] 下载 ZIP: ${zipUrl}`);
      const zipRes = await fetchWithTimeout(zipUrl, {}, 30000);
      if (!zipRes.ok) throw new Error(`下载失败`);
      zipBuf = await zipRes.arrayBuffer();
    }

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
async function deployByType(type, id, token, kv, name, source, kvAction = 'keep', envs = [], kvBinding = '', customDomain = '', cfDomain = false, kvs = [], cronTrigger = null) {
  const t = String(type || "").toLowerCase();
  const src = source || "default";
  if (!t || !id || !token || !name) return { success: false, error: "参数缺失", logs: ["ERR"], status: 400, resolvedSourceUrl: src, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
  if (t === "worker") return deployWorkerCore(id, token, kv || "", name, src, kvAction, envs, kvBinding, customDomain, !!cfDomain, kvs, cronTrigger);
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
      cronTrigger: b.cronTrigger || null,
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
  const result = await deployByType(p.type, p.id, resolvedToken, p.kv, p.name, p.source, p.kvAction, p.envs, p.kvBinding, p.customDomain, enableCf, p.kvs, p.cronTrigger);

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

  const hasDirectCode = typeof b.directCode === "string" && b.directCode.trim().length > 0;
  const prefix = hasDirectCode ? "" : await getSystemPrefix(env);
  const codeUrl = hasDirectCode
    ? (b.sourceLabel || (b.codeUrl && b.codeUrl.trim()) || "直接输入/本地文件")
    : processSourceUrl(b.codeUrl, prefix);
  const directCode = hasDirectCode ? b.directCode : null;

  const r = await deployWorkerCore(
    b.accountId, resolvedToken, b.kvName, b.workerName, codeUrl,
    b.kvAction || 'keep', b.envs || [], b.kvBinding || '', b.customDomain || '', enableCf, b.kvs || [], b.cronTrigger || null, directCode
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

  const hasLocalZip = typeof b.zipBase64 === "string" && b.zipBase64.length > 0;
  const prefix = hasLocalZip ? "" : await getSystemPrefix(env);
  const zipUrl = hasLocalZip
    ? (b.sourceLabel || `本地文件: ${b.projectName || "pages"}.zip`)
    : processSourceUrl(b.zipUrl, prefix);
  const directZipBuf = hasLocalZip ? base64ToArrayBuffer(b.zipBase64) : null;

  const r = await deployPagesCore(
    b.accountId, resolvedToken, b.kvName, b.projectName, zipUrl,
    b.kvAction || 'keep', b.envs || [], b.kvBinding || '', b.kvs || [], b.customDomain || '', directZipBuf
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
    if (body.maxDeployRecords !== undefined) {
      const m = parseInt(body.maxDeployRecords, 10);
      data.maxDeployRecords = (!isNaN(m) && m >= 0) ? m : DEFAULT_MAX_DEPLOY_RECORDS;
    }
    if (body.defaultRecordPageSize !== undefined) {
      const allowed = [10, 20, 50, 100, "all"];
      const ps = body.defaultRecordPageSize === "all" ? "all" : parseInt(body.defaultRecordPageSize, 10);
      data.defaultRecordPageSize = allowed.includes(ps) ? ps : 20;
    }
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({
      success: true,
      defaultPrefix: data.defaultPrefix,
      prefixes: data.prefixes,
      maxDeployRecords: data.maxDeployRecords ?? DEFAULT_MAX_DEPLOY_RECORDS,
      defaultRecordPageSize: data.defaultRecordPageSize || 20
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
        return new Response(JSON.stringify({ success: false, error: "服务器标识名称已存在，请使用其他名称" }), { status: 400, headers: { "Content-Type": "application/json" } });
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
    { key: "single", href: "/single", label: "🚀 单独部署" },
    { key: "autodeploy", href: "/autodeploy", label: "⚡ 自动部署" },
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
    <div class="modal-content" style="max-width: 820px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
        <h3 style="font-size:17px; color:#1e293b;">📖 系统功能与操作方法详细指南</h3>
        <button type="button" id="btnCloseGuideTop" class="btn-icon" style="font-size:16px;">✖</button>
      </div>

      <div class="guide-section">
        <h4>一、前置准备与页面全局结构</h4>
        <ul>
          <li><strong>KV 绑定与登录鉴权（env.KV / env.PASSWORD）</strong>：部署本控制台 Worker 时需绑定名为 <code>KV</code> 的命名空间，所有配置、指纹与部署记录均持久化保存在其中；若设置了 <code>env.PASSWORD</code> 或代码内 <code>PASSWORD</code>，访问时需先在登录页验证密码（成功后写入有效期 30 天的 <code>cf_auth</code> 登录 Cookie，点击底部“🚪 退出登录”可清除登录状态）。</li>
          <li><strong>顶部导航与页脚版本检测（CURRENT_VERSION）</strong>：每个页面顶部提供“📦 项目部署、☣️ 机房部署、🚀 单独部署、⚡ 自动部署、📜 部署记录、⚙️ 系统设置”六个核心页面切换按钮，页脚固定显示“📖 使用方法”“🚪 退出登录”与版本号；系统会自动比对远程 <code>version.json</code>，发现新版本时高亮提示并支持一键弹窗在线更新 <code>install</code> Worker。</li>
          <li><strong>推荐操作顺序</strong>：先在<strong>⚙️ 系统设置</strong>中配置缺省地址前缀、服务器组与 Worker/Pages 项目 → 再前往<strong>📦 项目部署</strong>或<strong>☣️ 机房部署</strong>执行批量部署 → 需要源站变更自动同步时前往<strong>⚡ 自动部署</strong>配置规则 → 最后在<strong>📜 部署记录</strong>中核查结果与导出明细。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>二、📦 项目部署页面（/、/index.html、/projects）</h4>
        <ul>
          <li><strong>页面定位</strong>：以“项目”为核心维度进行跨服务器批量分发，适合同一套代码需要同步推送到多个 Cloudflare 账号的场景。</li>
          <li><strong>项目列表与隐藏折叠区</strong>：展示已开启“显示”的 Worker 与 Pages 项目；在系统设置中取消勾选“显示”的项目会自动收纳进底部“隐藏的项目”折叠栏，点击可展开调用。</li>
          <li><strong>目标服务器卡片（已绑定 / 未绑定分组）</strong>：点击任意项目即可展开其关联的服务器列表（区分已绑定服务器与未绑定服务器），勾选一个或多个目标服务器组；展开项目详情还可在当前页面临时调整 KV、代码源/ZIP 地址、子域名或 ENV 并直接保存。</li>
          <li><strong>一键批量部署与结果汇总</strong>：点击部署后，系统按所选“项目 × 目标服务器”组合依次调用部署接口，实时输出每个节点的创建/更新状态、自定义域名绑定结果与详细执行日志。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>三、☣️ 机房部署页面（/dashboard）</h4>
        <ul>
          <li><strong>页面定位</strong>：以“服务器组（机房）”为核心维度管理单个 Cloudflare 账号下的全量部署，适合对某一机房集中下发整组或多项服务。</li>
          <li><strong>24 小时 Cloudflare 请求额度进度条</strong>：当服务器组开启“显示用量”开关时，卡片顶部会调用 Cloudflare GraphQL 接口统计近 24 小时 Workers 与 Pages 总请求量，并以进度条直观展示已用额度与 <code>100,000</code> 日限额的占比。</li>
          <li><strong>机房内三列选择区（项目分组 / Workers / Pages）</strong>：
            <br>• <strong>项目分组列</strong>：仅当某个分组内所有已启用的 Worker 和 Pages 均已附加到当前服务器组时才会显示，勾选分组可一键连带选中组内全部项目。
            <br>• <strong>Workers / Pages 列</strong>：支持单独勾选或取消本机房关联的单个项目。</li>
          <li><strong>组环境变量开关与临时部署</strong>：勾选“为本组选中项目附加组 ENV”时，会自动将服务器组预设的默认 ENV 注入本次部署（若与项目自身 ENV 重名，以项目独立 ENV 为准）；此外支持直接发起不依赖预设模板的“临时部署”。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>四、🚀 单独部署页面（/single）</h4>
        <ul>
          <li><strong>页面定位</strong>：面向临时测试或一次性发版，无需提前在系统设置中创建服务器组或项目模板即可独立完成部署。</li>
          <li><strong>服务器凭据快速回填</strong>：支持手动输入 32 位 <code>Account ID</code> 与 <code>API Token</code>，也可直接从顶部已保存的服务器组下拉框中选择账号自动填充凭据。</li>
          <li><strong>Worker 单独部署卡片</strong>：填写脚本名称后，支持三种代码输入方式（优先级从高到低）：① 选择本地 <code>.js</code> 代码文件读取 → ② 在文本框中直接粘贴代码 → ③ 填写远程代码源 URL（支持 <code>default</code> 或相对路径自动拼接缺省前缀）；同时支持按需添加 KV 绑定、环境变量及绑定自定义域名。</li>
          <li><strong>Pages 单独部署卡片</strong>：填写 Pages 项目名称后，支持两种包体来源（优先级从高到低）：① 上传本地 <code>.zip</code> 压缩包直接发布 → ② 填写远程 ZIP 下载地址（支持 <code>default</code> 或相对路径）；同样支持配置 KV 绑定、环境变量与自定义域名。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>五、⚡ 自动部署页面（/autodeploy）</h4>
        <ul>
          <li><strong>页面定位</strong>：监控 GitHub 或远程源码/ZIP 文件变化，当上游文件更新时自动向绑定的服务器组重新部署，实现无人值守持续同步。</li>
          <li><strong>任务勾选与指纹基线初始化</strong>：在页面中勾选需要托管的 Worker/Pages 项目及对应的目标服务器组，点击“设置自动部署”保存规则；系统会立即拉取各任务源码并计算 SHA-256 指纹作为初始基线（Worker 统一换行符 <code>\r\n</code>→<code>\n</code> 后计算；Pages 解压 ZIP 后按文件路径排序，综合各文件大小与 SHA-256 清单计算总指纹）。</li>
          <li><strong>立即侦测与自动补偿机制</strong>：可随时点击“立即侦测一次”手动触发比对，也可由 Cloudflare Cron Triggers 定时驱动；仅当某任务的所有目标服务器全部部署成功时才会更新为新指纹，若部分节点失败则保留旧指纹，确保下次侦测自动补发失败节点。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>六、📜 部署记录页面（/records）</h4>
        <ul>
          <li><strong>顶部工具栏（搜索、筛选、分页条数与导出）</strong>：
            <br>• <strong>关键词搜索与状态筛选</strong>：输入关键字可检索项目名、服务器、部署方式、时间、域名及详情内容；下拉框可按“全部状态 / 成功 / 失败 / 进行中”过滤。
            <br>• <strong>每页条数切换</strong>：支持 <code>10条 / 20条 / 50条 / 100条 / 全部</code> 即时切换（初始值读取系统设置的默认每页条数）。
            <br>• <strong>数据导出</strong>：点击“📤 导出 JSON”下载当前筛选结果的中文化 JSON 文件；点击“📊 导出 XLSX”自动加载 SheetJS 并生成 Excel 表格下载。</li>
          <li><strong>标签式记录列表与展开详情卡片</strong>：每条记录默认以紧凑标签栏展示序号、部署时间、项目名、触发来源（如手动部署、自动部署、API 调用）、状态、服务器标识、部署方式与域名；点击任意记录条可展开详情网格（所有字段自动映射为中文名称，KV、环境变量与日志排在底部并自适应宽行），点击“📋 复制详情”可一键复制整条记录的中文化 JSON。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>七、⚙️ 系统设置页面（/accounts）各设置卡片详解</h4>
        <ul>
          <li><strong>1. 服务器组设置卡片</strong>：
            <br>• <strong>基础与认证参数</strong>：<code>服务器标识名称</code>（必填唯一标识）、<code>服务器说明</code>、<code>Account ID</code>（32 位必填）、CF 账号/密码/邮箱密码（支持明文切换）及 <code>Global API Key</code>（可选）。
            <br>• <strong>API Token 区</strong>：支持添加多个 Token、调整上下顺序并单选标记“使用”，部署与用量查询自动调用当前生效 Token。
            <br>• <strong>域名与 CF 域名开关</strong>：在“绑定的域名区”维护根域名并勾选“显示”后，可在“域名设置”中勾选为“使用”（未勾选为“备用”），部署带子域名的项目时自动拼接为 <code>子域名.根域名</code> 并绑定；勾选 <code>CF域名</code> 时开启 Worker 的 <code>workers.dev</code>（Production 开、Preview 关），关闭则禁用。
            <br>• <strong>关联与显示开关</strong>：配置默认组环境变量、附加项目分组/Worker/Pages；<code>显示</code> 控制是否在机房部署页展示该组，<code>显示用量</code> 控制是否拉取 24 小时请求额度进度条。</li>
          <li><strong>2. Worker / Pages 项目设置卡片</strong>：
            <br>• <strong>基础参数</strong>：<code>项目名称</code>（Cloudflare 脚本或项目名）、<code>显示</code> 开关（关闭后移入隐藏项目区）、<code>代码源/ZIP 地址</code>（支持完整 URL、<code>default</code> 或自动拼接缺省前缀的相对路径）、<code>项目子域名</code>（自动与服务器组“使用”域名组合绑定）。
            <br>• <strong>KV 绑定设置</strong>：配置代码中变量名（如 <code>KV</code>）与 KV 仓库名；若同名仓库已存在，选 <code>保留</code> 则直接复用，选 <code>清空</code> 则删除旧仓库后重建同名空仓库。
            <br>• <strong>自动运行（仅 Worker）与独立环境变量</strong>：Worker 可开启 Cron 定时触发器并设定运行间隔（分钟/小时/天）；项目独立环境变量支持按变量名设置 <code>保留</code>（已存在则不覆盖）或 <code>替换</code>（强制更新为新值）。</li>
          <li><strong>3. 项目分组设置卡片</strong>：支持新建/编辑项目分组、上下调整排序、批量勾选/全选组内包含的 Worker 与 Pages，以及在保存分组时同步勾选或取消绑定目标服务器组。</li>
          <li><strong>4. 自动部署全局设置卡片</strong>：控制全局自动部署总开关、设置后台定时侦测频率（分钟，默认 <code>30</code>，最小 <code>1</code>）、查看最近一次侦测时间；点击“清空计划”需在 5 秒内二次点击确认，防止误删全部自动部署规则。</li>
          <li><strong>5. 部署记录设置与缺省地址前缀卡片</strong>：可设置 KV 中保留的最大部署记录条数（默认 <code>200</code>，填 <code>0</code> 为不限制）及部署记录页默认每页显示条数；缺省地址前缀支持新增、修改、删除、排序与切换当前启用前缀（保存时自动补全末尾 <code>/</code>），填写相对路径时自动拼接该前缀。</li>
          <li><strong>6. 数据备份、恢复与导入导出卡片</strong>：支持一键在 KV 中生成带时间戳的配置快照（<code>backup_YYYYMMDD_HHMMSS</code>）、从历史快照列表随时还原、清空历史记录，以及将全部 KV 数据导出为 JSON 文件或上传 JSON 备份覆盖恢复。</li>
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
                (type === 'worker' ? (function () {
                  const cronCfg = (proj.cronTrigger && typeof proj.cronTrigger === 'object') ? proj.cronTrigger : { enabled: false, value: '', unit: 'minute' };
                  const unitLabel = { minute: '分钟', hour: '小时', day: '天', week: '周', month: '月', year: '年' };
                  const badgeTxt = (cronCfg.enabled && String(cronCfg.value || '').trim())
                    ? ('每 ' + cronCfg.value + ' ' + (unitLabel[cronCfg.unit] || '分钟'))
                    : '未启用';
                  return '<div style="margin-bottom:8px; border:1px solid #e2e8f0; border-radius:6px; background:#fafbfc; overflow:hidden;">' +
                    '<div class="pdep-cron-header" style="padding:6px 8px; background:#f1f5f9; cursor:pointer; display:flex; justify-content:space-between; align-items:center; font-size:12px; font-weight:600; color:#334155; user-select:none;">' +
                      '<span>⏱️ 自动运行 <span class="pdep-cron-badge" style="font-size:10.5px; color:#c2410c; background:#fff7ed; border:1px solid #fed7aa; padding:1px 6px; border-radius:99px; margin-left:4px; font-weight:normal;">' + escapeHtml(badgeTxt) + '</span></span>' +
                      '<span class="pdep-cron-arrow" style="font-size:10px; color:#94a3b8;">▼</span>' +
                    '</div>' +
                    '<div class="pdep-cron-body" style="display:none; padding:8px; border-top:1px solid #e2e8f0; background:#fff;">' +
                      '<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">' +
                        '<label style="display:inline-flex; align-items:center; margin:0; cursor:pointer; font-size:12px; color:#1e293b;">' +
                          '<input type="checkbox" class="pdep-cron-enabled"' + (cronCfg.enabled ? ' checked' : '') + '> 启用' +
                        '</label>' +
                        '<input type="number" class="mini-input pdep-cron-val" min="1" placeholder="频率" value="' + escapeHtml(cronCfg.value || '') + '" style="width:68px;">' +
                        '<select class="mini-select pdep-cron-unit" style="width:68px; padding:6px 4px !important;">' +
                          '<option value="minute"' + ((cronCfg.unit || 'minute') === 'minute' ? ' selected' : '') + '>分钟</option>' +
                          '<option value="hour"' + (cronCfg.unit === 'hour' ? ' selected' : '') + '>小时</option>' +
                          '<option value="day"' + (cronCfg.unit === 'day' ? ' selected' : '') + '>天</option>' +
                          '<option value="week"' + (cronCfg.unit === 'week' ? ' selected' : '') + '>周</option>' +
                          '<option value="month"' + (cronCfg.unit === 'month' ? ' selected' : '') + '>月</option>' +
                          '<option value="year"' + (cronCfg.unit === 'year' ? ' selected' : '') + '>年</option>' +
                        '</select>' +
                      '</div>' +
                    '</div>' +
                  '</div>';
                })() : '') +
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
			// 勾选任意服务器时，自动勾选当前项目复选框，避免漏选项目导致保存为 0 项
			if (this.checked && nodeEl) {
			  const projCb = nodeEl.querySelector('.pdep-proj-cb');
			  if (projCb && !projCb.checked) {
				projCb.checked = true;
				syncSectionCheckbox(projCb.dataset.section);
			  }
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

        document.querySelectorAll('.pdep-cron-header').forEach(hdr => {
          hdr.addEventListener('click', function () {
            const body = this.nextElementSibling;
            const arrow = this.querySelector('.pdep-cron-arrow');
            if (!body) return;
            const isOpen = body.style.display !== 'none';
            body.style.display = isOpen ? 'none' : 'block';
            if (arrow) arrow.textContent = isOpen ? '▼' : '▲';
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
              codeUrl: edited.codeUrl,
              ...(type === 'worker' ? { cronTrigger: edited.cronTrigger } : {})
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
        let cronTrigger = baseProj.cronTrigger || { enabled: false, value: '', unit: 'minute' };
        if (type === 'worker') {
          const cEn = nodeEl.querySelector('.pdep-cron-enabled');
          const cVal = nodeEl.querySelector('.pdep-cron-val');
          const cUnit = nodeEl.querySelector('.pdep-cron-unit');
          if (cEn && cVal && cUnit) {
            cronTrigger = { enabled: cEn.checked, value: cVal.value.trim(), unit: cUnit.value };
          }
        }

        return {
          ...baseProj,
          kvs,
          kvBinding: firstKv.binding,
          kvName: firstKv.name,
          kvAction: firstKv.action,
          envs,
          subdomain,
          codeUrl,
          ...(type === 'worker' ? { cronTrigger } : {})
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
              ...(t.type === 'worker' ? { cronTrigger: t.proj.cronTrigger || null } : {}),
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

// ==================== 单独部署页面 ====================
function getSingleDeployPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>单独部署 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .form-group { margin-bottom: 14px; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 5px; color: #475569; }
    .radio-group { display: flex; gap: 20px; align-items: center; padding: 4px 0; }
    .radio-label { display: inline-flex; align-items: center; cursor: pointer; font-size: 13px; margin-bottom: 0; }
    .code-editor-textarea {
      height: 210px; background: #0f172a; color: #f8fafc;
      border: 1px solid #cbd5e1; font-size: 12.5px; line-height: 1.5;
    }
    .code-editor-textarea:focus { border-color: var(--primary); box-shadow: 0 0 0 3px rgba(243, 128, 32, 0.1); }
    .file-upload-box {
      border: 1px dashed #cbd5e1; border-radius: 8px; padding: 10px 12px;
      background: #f8fafc; display: flex; align-items: center; justify-content: space-between;
      gap: 10px; flex-wrap: wrap;
    }
    .file-meta-text { font-size: 12px; color: #64748b; word-break: break-all; }
    .clear-file-btn {
      background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1;
      border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer;
    }
    .clear-file-btn:hover { background: #e2e8f0; color: #1e293b; }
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
      <div class="form-group">
        <label>选择已存服务器</label>
        <select id="savedServerSelect">
          <option value="">手动填写</option>
        </select>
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

      <!-- Worker 专属：直接输入代码 + 本地文件上传 -->
      <div id="workerCodeSection">
        <div class="form-group">
          <label>本地代码文件上传（可选，读取后填入下方代码框）</label>
          <div class="file-upload-box">
            <input type="file" id="workerFileInput" accept=".js,.mjs,.cjs,.ts,.txt,application/javascript,text/javascript">
            <span id="workerFileHint" class="file-meta-text">未选择本地文件</span>
            <button type="button" id="btnClearWorkerFile" class="clear-file-btn">清除</button>
          </div>
        </div>
        <div class="form-group">
          <label>Worker 代码内容（可选，填写后优先于代码源地址部署）</label>
          <textarea id="workerDirectCode" class="code-editor-textarea" placeholder="在此粘贴或输入 Worker 代码（支持 ES Module export default 或传统 addEventListener 写法）..."></textarea>
        </div>
      </div>

      <!-- Pages 专属：本地 ZIP 文件上传 -->
      <div id="pagesFileSection" style="display:none;">
        <div class="form-group">
          <label>本地 ZIP 文件上传（可选，选择后优先于 ZIP 文件地址部署）</label>
          <div class="file-upload-box">
            <input type="file" id="pagesZipFileInput" accept=".zip,application/zip,application/x-zip-compressed">
            <span id="pagesZipHint" class="file-meta-text">未选择 ZIP 文件</span>
            <button type="button" id="btnClearPagesZip" class="clear-file-btn">清除</button>
          </div>
        </div>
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
    let uploadedWorkerFileName = '';
    let selectedPagesZipFile = null;

    function syncDeployTypeUi() {
      const val = document.querySelector('input[name="deployType"]:checked').value;
      const isW = val === 'worker';
      document.getElementById('projectNameLabel').textContent = isW ? 'Worker 名称' : 'Pages 项目名称';
      document.getElementById('projectName').placeholder = isW ? '如 my-worker' : '如 my-pages';
      document.getElementById('sourceUrlLabel').textContent = isW ? '代码源地址（可选）' : 'ZIP 文件地址（可选）';
      document.getElementById('workerCodeSection').style.display = isW ? 'block' : 'none';
      document.getElementById('pagesFileSection').style.display = isW ? 'none' : 'block';
    }

    document.querySelectorAll('input[name="deployType"]').forEach(r => {
      r.addEventListener('change', syncDeployTypeUi);
    });

    document.getElementById('workerFileInput').addEventListener('change', async function (e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        document.getElementById('workerDirectCode').value = text;
        uploadedWorkerFileName = file.name;
        document.getElementById('workerFileHint').textContent = '已读取: ' + file.name + ' (' + file.size + ' 字节)';
      } catch (err) {
        alert('读取文件失败: ' + err.message);
      }
    });

    document.getElementById('btnClearWorkerFile').addEventListener('click', function () {
      document.getElementById('workerFileInput').value = '';
      document.getElementById('workerDirectCode').value = '';
      uploadedWorkerFileName = '';
      document.getElementById('workerFileHint').textContent = '未选择本地文件';
    });

    document.getElementById('pagesZipFileInput').addEventListener('change', function (e) {
      const file = e.target.files && e.target.files[0];
      if (!file) {
        selectedPagesZipFile = null;
        document.getElementById('pagesZipHint').textContent = '未选择 ZIP 文件';
        return;
      }
      selectedPagesZipFile = file;
      document.getElementById('pagesZipHint').textContent = '已选择: ' + file.name + ' (' + (file.size / 1024).toFixed(1) + ' KB)';
    });

    document.getElementById('btnClearPagesZip').addEventListener('click', function () {
      document.getElementById('pagesZipFileInput').value = '';
      selectedPagesZipFile = null;
      document.getElementById('pagesZipHint').textContent = '未选择 ZIP 文件';
    });

    async function arrayBufferToBase64(buf) {
      const bytes = new Uint8Array(buf);
      const chunkSize = 0x8000;
      let binary = '';
      for (let i = 0; i < bytes.length; i += chunkSize) {
        const sub = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode.apply(null, sub);
      }
      return btoa(binary);
    }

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
      let payload;

      try {
        if (type === 'worker') {
          const directCode = document.getElementById('workerDirectCode').value;
          const hasDirect = directCode && directCode.trim().length > 0;
          payload = {
            accountId, apiToken, kvBinding, kvName, kvAction, kvs,
            workerName: projectName,
            codeUrl: sourceUrl,
            ...(hasDirect ? {
              directCode,
              sourceLabel: sourceUrl || (uploadedWorkerFileName ? ('本地文件: ' + uploadedWorkerFileName) : '直接输入代码')
            } : {}),
            envs,
            triggerSource: '单独部署'
          };
        } else {
          payload = {
            accountId, apiToken, kvBinding, kvName, kvAction, kvs,
            projectName,
            zipUrl: sourceUrl,
            envs,
            triggerSource: '单独部署'
          };
          if (selectedPagesZipFile) {
            const buf = await selectedPagesZipFile.arrayBuffer();
            payload.zipBase64 = await arrayBufferToBase64(buf);
            payload.sourceLabel = '本地文件: ' + selectedPagesZipFile.name;
          }
        }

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

    syncDeployTypeUi();
	
	let singleSavedAccounts = [];

    function getSingleAccountToken(acc) {
      if (!acc) return '';
      if (Array.isArray(acc.apiTokens) && acc.apiTokens.length > 0) {
        const active = acc.apiTokens.find(t => t.active) || acc.apiTokens[0];
        if (active && active.value) return active.value;
      }
      return acc.token || '';
    }

    async function loadSavedServersForSingleDeploy() {
      const sel = document.getElementById('savedServerSelect');
      if (!sel) return;
      try {
        const res = await fetch('/api/accounts');
        const data = await res.json();
        if (!data.success || !Array.isArray(data.accounts)) return;

        singleSavedAccounts = data.accounts;
        sel.innerHTML = '';

        const manualOpt = document.createElement('option');
        manualOpt.value = '';
        manualOpt.textContent = '手动填写';
        sel.appendChild(manualOpt);

        singleSavedAccounts.forEach((acc, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          const labelParts = [acc.identifier || acc.accountId || ('服务器 ' + (idx + 1))];
          if (acc.description) labelParts.push(acc.description);
          if (acc.show === false) labelParts.push('[隐藏]');
          opt.textContent = labelParts.join(' - ');
          sel.appendChild(opt);
        });
      } catch (err) {
        console.error('加载已存服务器列表失败:', err);
      }
    }

    document.getElementById('savedServerSelect').addEventListener('change', function () {
      const accInput = document.getElementById('accountId');
      const tokInput = document.getElementById('apiToken');
      if (this.value === '') {
        accInput.value = '';
        tokInput.value = '';
        return;
      }
      const acc = singleSavedAccounts[parseInt(this.value, 10)];
      if (!acc) return;
      accInput.value = acc.accountId || '';
      tokInput.value = getSingleAccountToken(acc);
    });

    loadSavedServersForSingleDeploy();
	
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
                (type === 'worker' ? (function () {
                  const rawCron = (savedTask && savedTask.cronTrigger) ? savedTask.cronTrigger : (proj.cronTrigger || { enabled: false, value: '', unit: 'minute' });
                  const cronCfg = (rawCron && typeof rawCron === 'object') ? rawCron : { enabled: false, value: '', unit: 'minute' };
                  const unitLabel = { minute: '分钟', hour: '小时', day: '天', week: '周', month: '月', year: '年' };
                  const badgeTxt = (cronCfg.enabled && String(cronCfg.value || '').trim())
                    ? ('每 ' + cronCfg.value + ' ' + (unitLabel[cronCfg.unit] || '分钟'))
                    : '未启用';
                  return '<div style="margin-bottom:8px; border:1px solid #e2e8f0; border-radius:6px; background:#fafbfc; overflow:hidden;">' +
                    '<div class="pdep-cron-header" style="padding:6px 8px; background:#f1f5f9; cursor:pointer; display:flex; justify-content:space-between; align-items:center; font-size:12px; font-weight:600; color:#334155; user-select:none;">' +
                      '<span>⏱️ 自动运行 <span class="pdep-cron-badge" style="font-size:10.5px; color:#c2410c; background:#fff7ed; border:1px solid #fed7aa; padding:1px 6px; border-radius:99px; margin-left:4px; font-weight:normal;">' + escapeHtml(badgeTxt) + '</span></span>' +
                      '<span class="pdep-cron-arrow" style="font-size:10px; color:#94a3b8;">▼</span>' +
                    '</div>' +
                    '<div class="pdep-cron-body" style="display:none; padding:8px; border-top:1px solid #e2e8f0; background:#fff;">' +
                      '<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">' +
                        '<label style="display:inline-flex; align-items:center; margin:0; cursor:pointer; font-size:12px; color:#1e293b;">' +
                          '<input type="checkbox" class="pdep-cron-enabled"' + (cronCfg.enabled ? ' checked' : '') + '> 启用' +
                        '</label>' +
                        '<input type="number" class="mini-input pdep-cron-val" min="1" placeholder="频率" value="' + escapeHtml(cronCfg.value || '') + '" style="width:68px;">' +
                        '<select class="mini-select pdep-cron-unit" style="width:68px; padding:6px 4px !important;">' +
                          '<option value="minute"' + ((cronCfg.unit || 'minute') === 'minute' ? ' selected' : '') + '>分钟</option>' +
                          '<option value="hour"' + (cronCfg.unit === 'hour' ? ' selected' : '') + '>小时</option>' +
                          '<option value="day"' + (cronCfg.unit === 'day' ? ' selected' : '') + '>天</option>' +
                          '<option value="week"' + (cronCfg.unit === 'week' ? ' selected' : '') + '>周</option>' +
                          '<option value="month"' + (cronCfg.unit === 'month' ? ' selected' : '') + '>月</option>' +
                          '<option value="year"' + (cronCfg.unit === 'year' ? ' selected' : '') + '>年</option>' +
                        '</select>' +
                      '</div>' +
                    '</div>' +
                  '</div>';
                })() : '') +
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

        document.querySelectorAll('.pdep-cron-header').forEach(hdr => {
          hdr.addEventListener('click', function () {
            const body = this.nextElementSibling;
            const arrow = this.querySelector('.pdep-cron-arrow');
            if (!body) return;
            const isOpen = body.style.display !== 'none';
            body.style.display = isOpen ? 'none' : 'block';
            if (arrow) arrow.textContent = isOpen ? '▼' : '▲';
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
              kvs: edited.kvs, kvBinding: edited.kvBinding, kvName: edited.kvName, kvAction: edited.kvAction,
              envs: edited.envs, subdomain: edited.subdomain, codeUrl: edited.codeUrl,
              ...(type === 'worker' ? { cronTrigger: edited.cronTrigger } : {})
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
        let cronTrigger = baseProj.cronTrigger || { enabled: false, value: '', unit: 'minute' };
        if (type === 'worker') {
          const cEn = nodeEl.querySelector('.pdep-cron-enabled');
          const cVal = nodeEl.querySelector('.pdep-cron-val');
          const cUnit = nodeEl.querySelector('.pdep-cron-unit');
          if (cEn && cVal && cUnit) {
            cronTrigger = { enabled: cEn.checked, value: cVal.value.trim(), unit: cUnit.value };
          }
        }

        return { ...baseProj, kvs, kvBinding: firstKv.binding, kvName: firstKv.name, kvAction: firstKv.action, envs, subdomain, codeUrl, ...(type === 'worker' ? { cronTrigger } : {}) };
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
              ...(type === 'worker' ? { cronTrigger: editedProj.cronTrigger } : {}),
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

// ==================== 系统设置页面（原“账户管理”） ====================
function getAccountsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>账户与项目设置</title><style>${GLOBAL_STYLE}
    .action-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; margin-bottom: 20px; }
    .action-bar button { padding: 10px; font-size: 13px; }

    .zone-card { border: 1px solid var(--border); border-radius: 10px; margin-bottom: 16px; background: #fff; overflow: hidden; }
    .zone-header { display: flex; justify-content: space-between; align-items: center; padding: 14px 18px; background: #fafbfc; cursor: pointer; user-select: none; transition: 0.2s; }
    .zone-header:hover { background: #f1f2f6; }
    .zone-title { font-size: 15px; font-weight: 600; color: #1e293b; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .zone-badge { font-size: 11px; background: #fff7ed; color: var(--primary); border: 1px solid #fed7aa; padding: 2px 8px; border-radius: 99px; font-weight: 500; }
    .zone-header-right { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
    .zone-arrow { color: #94a3b8; font-size: 12px; width: 16px; text-align: center; }
    .zone-body { display: none; padding: 16px 18px; border-top: 1px solid var(--border); background: #fff; }
    .zone-body.active { display: block; }

    .hidden-proj-wrapper { margin-top: 12px; border: 1px dashed #cbd5e1; border-radius: 8px; background: #f8fafc; overflow: hidden; }
    .hidden-proj-header { padding: 8px 12px; font-size: 12px; font-weight: 500; color: #64748b; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; }
    .hidden-proj-header:hover { background: #f1f5f9; color: #334155; }
    .hidden-proj-body { display: none; padding: 8px 10px; border-top: 1px dashed #cbd5e1; background: #fff; }
    .hidden-proj-body.active { display: block; }

    .account-item { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; background: #fff; overflow: hidden; }
    .account-item:last-child { margin-bottom: 0; }
    .account-header { background: #fafbfc; padding: 12px 16px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; }
    .account-header:hover { background: #f1f2f6; }
    .account-header-left { flex: 1; min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
    .account-header-left h3 { font-size: 15px; font-weight: 600; margin: 0; color: #1e293b; }
    .account-header-right { display: flex; gap: 4px; flex-shrink: 0; align-items: center; }

    .project-list { display: none; padding: 15px; border-top: 1px solid var(--border); }
    .project-list.active { display: block; }

    .project-detail { background: #fafbfc; border: 1px solid #eaedf1; padding: 10px 12px; margin: 6px 0; border-radius: 6px; font-size: 12px; display: flex; justify-content: space-between; align-items: center; }
    .project-detail:first-child { margin-top: 0; }
    .project-detail:last-child { margin-bottom: 0; }
    .project-detail-info { flex: 1; min-width: 0; color: #64748b; line-height: 1.5; }
    .project-detail-info b { color: #334155; font-size: 13px; }
    .project-detail-actions { display: flex; gap: 4px; flex-shrink: 0; margin-left: 10px; }

    .pgrp-card { border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 10px; background: #fff; overflow: hidden; }
    .pgrp-card:last-child { margin-bottom: 0; }
    .pgrp-header { display: flex; justify-content: space-between; align-items: center; padding: 11px 14px; background: #fafbfc; cursor: pointer; user-select: none; transition: 0.2s; }
    .pgrp-header:hover { background: #f1f2f6; }
    .pgrp-header-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
    .pgrp-name-text { font-size: 14px; font-weight: 600; color: #1e293b; }
    .pgrp-header-right { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
    .pgrp-body { display: none; padding: 12px 14px; border-top: 1px solid #e2e8f0; background: #fff; }
    .pgrp-body.active { display: block; }
    .pgrp-bound-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .bound-chip { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; padding: 3px 8px; border-radius: 6px; background: #f8fafc; border: 1px solid #cbd5e1; color: #334155; }
    .bound-chip .unbind-x { color: #ef4444; cursor: pointer; font-weight: 700; padding: 0 2px; }
    .bound-chip .unbind-x:hover { color: #b91c1c; }

    .att-grp-block { border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: #fff; overflow: hidden; }
    .att-grp-header { display: flex; justify-content: space-between; align-items: center; padding: 7px 10px; background: #f1f5f9; cursor: pointer; font-size: 12.5px; font-weight: 600; color: #334155; user-select: none; }
    .att-grp-body { display: none; padding: 8px 10px; border-top: 1px solid #e2e8f0; background: #fafbfc; }
    .att-grp-body.active { display: block; }

    .tag-pill { display: inline-block; font-size: 11px; padding: 2px 7px; border-radius: 4px; background: #f1f5f9; color: #475569; margin-right: 4px; margin-top: 3px; }
    .tag-pill.worker { background: #fff7ed; color: #c2410c; border: 1px solid #ffedd5; }
    .tag-pill.page { background: #eff6ff; color: #1d4ed8; border: 1px solid #dbeafe; }
    .tag-pill.grp { background: #f3e8ff; color: #6d28d9; border: 1px solid #ddd6fe; }
    .tag-pill.domain { background: #ecfdf5; color: #047857; border: 1px solid #d1fae5; }
    .tag-pill.cf-on { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; }
    .tag-pill.cf-off { background: #f1f5f9; color: #64748b; }

    .attach-box { background: #f8fafc; padding: 10px; border: 1px solid #e2e8f0; border-radius: 6px; max-height: 220px; overflow-y: auto; }
    .attach-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px; }
    .attach-item { display: flex; align-items: center; font-size: 13px; color: #334155; cursor: pointer; padding: 4px 6px; border-radius: 4px; background: #fff; border: 1px solid #eaedf1; }
    .attach-item:hover { border-color: var(--primary); }

    .srv-bind-card { border: 1px solid #e2e8f0; border-radius: 8px; background: #fafbfc; overflow: hidden; margin-top: 8px; }
    .srv-bind-card.active { display: block; }
    .srv-bind-half { border-bottom: 1px dashed #cbd5e1; }
    .srv-bind-half:last-child { border-bottom: none; }
    .srv-bind-half-header { padding: 8px 12px; background: #f1f5f9; cursor: pointer; display: flex; justify-content: space-between; align-items: center; font-size: 12.5px; font-weight: 600; color: #334155; user-select: none; }
    .srv-bind-half-header:hover { background: #e2e8f0; }
    .srv-bind-half-body { display: none; padding: 10px; background: #fff; }
    .srv-bind-half-body.active { display: block; }

    .prefix-manage-row { display: flex; gap: 6px; align-items: center; background: #f8fafc; border: 1px solid #e2e8f0; padding: 8px 10px; border-radius: 8px; margin-bottom: 8px; }
    .prefix-manage-row input { flex: 1; padding: 7px 10px !important; font-size: 12px !important; background: #fff !important; }

    .auto-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; }
    .auto-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; }
    .auto-interval-box { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: #475569; margin: 0; white-space: nowrap; flex-shrink: 0; min-width: 195px; }
    .auto-interval-box input[type="number"] { width: 86px; padding: 7px 8px; font-size: 13px; background: #fff; }
    .auto-btn-group { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .btn-clear-plans { background: #d97706; color: #fff; padding: 7px 14px; font-size: 12.5px; }
    .btn-clear-plans:hover { background: #b45309; transform: translateY(-1px); }
    .btn-clear-plans.confirm-danger { background: #ef4444; color: #fff; }
    .btn-clear-plans.confirm-danger:hover { background: #dc2626; transform: translateY(-1px); }

    .form-group { margin-bottom: 12px; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 5px; color: #475569; }
    .add-btn { background: #e2e8f0; color: #475569; padding: 8px 12px; font-size: 13px; margin-top: 4px; }
    .add-btn:hover { background: #cbd5e1; }

    .id-desc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 14px; background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; }
    @media (max-width: 600px) { .id-desc-grid { grid-template-columns: 1fr; } }

    .sub-collapse { border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 10px; background: #fff; overflow: hidden; }
    .sub-collapse-header { background: #f8fafc; padding: 10px 14px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; font-size: 13px; font-weight: 600; color: #1e293b; user-select: none; }
    .sub-collapse-header:hover { background: #f1f5f9; }
    .sub-collapse-body { display: none; padding: 12px 14px; border-top: 1px solid #e2e8f0; background: #fafbfc; }
    .sub-collapse-body.active { display: block; }

    .two-col-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 600px) { .two-col-grid { grid-template-columns: 1fr; } }

    .sub-inner-box { border: 1px dashed #cbd5e1; border-radius: 8px; background: #fff; margin-top: 10px; overflow: hidden; }
    .sub-inner-header { padding: 8px 12px; background: #f1f5f9; cursor: pointer; display: flex; justify-content: space-between; align-items: center; font-size: 12.5px; font-weight: 600; color: #334155; user-select: none; }
    .sub-inner-body { display: none; padding: 10px 12px; border-top: 1px dashed #cbd5e1; }
    .sub-inner-body.active { display: block; }

    .list-item-card { display: flex; gap: 6px; align-items: center; background: #f8fafc; border: 1px solid #e2e8f0; padding: 7px 8px; border-radius: 6px; margin-bottom: 6px; flex-wrap: wrap; }
	
	/* 防止 flex / grid 子元素因内容过长撑破容器 */
	#zoneRecordSettingBody .auto-controls > * { max-width: 100%; min-width: 0; }
	#zoneRecordSettingBody .auto-interval-box input,
	#zoneRecordSettingBody .auto-interval-box select { max-width: 100%; box-sizing: border-box; }

	@media (max-width: 600px) {
	  #zoneRecordSettingBody .auto-row { flex-direction: column; align-items: stretch; padding: 10px 12px; gap: 10px; }
	  #zoneRecordSettingBody .auto-controls { flex-direction: column; align-items: stretch; gap: 10px; width: 100%; }
	  #zoneRecordSettingBody .auto-interval-box { display: flex; justify-content: space-between; align-items: center; width: 100%; min-width: 0 !important; white-space: normal; flex-shrink: 1; gap: 8px; }
	  #zoneRecordSettingBody .auto-interval-box > span { flex: 1; min-width: 0; line-height: 1.35; }
	  #zoneRecordSettingBody .auto-interval-box input[type="number"],
	  #zoneRecordSettingBody .auto-interval-box select { width: 104px !important; flex-shrink: 0; }
	  #zoneRecordSettingBody .auto-btn-group { width: 100%; }
	  #zoneRecordSettingBody .auto-btn-group button { width: 100%; }
	}
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("⚙️ 账户与项目配置管理")}

      <div class="action-bar">
        <button id="btnBackup" class="btn-primary" style="background:#10b981;">📦 备份配置</button>
        <button id="btnShowRestore" class="btn-primary" style="background:#f59e0b;">⏪ 恢复配置</button>
        <button id="btnExport" class="btn-primary" style="background:#8b5cf6;">📤 导出全部</button>
        <button id="btnImport" class="btn-primary" style="background:#3b82f6;">📥 导入配置</button>
        <input type="file" id="importFile" style="display:none" accept=".json">
      </div>

      <!-- ==================== 第一区：服务器设置（账户组） ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zone1Body">
          <div class="zone-title">🖥️ 服务器设置 <span class="zone-badge" id="zone1Count">0 组</span></div>
          <div class="zone-header-right">
            <button id="btnAddAccount" class="btn-primary" style="padding: 6px 12px; font-size: 12px;">➕ 添加服务器组</button>
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zone1Body" class="zone-body">
          <div id="accountList"></div>
        </div>
      </div>

      <!-- ==================== 第二区：Worker 项目区 ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zone2Body">
          <div class="zone-title">🚀 Worker 项目区 <span class="zone-badge" id="zone2Count">0 项</span></div>
          <div class="zone-header-right">
            <button id="btnAddGlobalWorker" class="btn-primary" style="padding: 6px 12px; font-size: 12px;">➕ 新增 Worker 项目</button>
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zone2Body" class="zone-body">
          <div id="globalWorkerList"></div>
        </div>
      </div>

      <!-- ==================== 第三区：Pages 项目区 ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zone3Body">
          <div class="zone-title">📄 Pages 项目区 <span class="zone-badge" id="zone3Count">0 项</span></div>
          <div class="zone-header-right">
            <button id="btnAddGlobalPage" class="btn-primary" style="padding: 6px 12px; font-size: 12px;">➕ 新增 Pages 项目</button>
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zone3Body" class="zone-body">
          <div id="globalPageList"></div>
        </div>
      </div>

      <!-- ==================== 项目分组设置区（Worker/Pages 设置区下） ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zoneGroupBody">
          <div class="zone-title">📦 项目分组设置 <span class="zone-badge" id="zoneGroupCount">0 组</span></div>
          <div class="zone-header-right">
            <button id="btnAddProjectGroup" class="btn-primary" style="padding: 6px 12px; font-size: 12px;">➕ 新建分组</button>
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zoneGroupBody" class="zone-body">
          <div id="projectGroupList"></div>
        </div>
      </div>

      <!-- ==================== 自动部署设置区 ==================== -->
      <div class="zone-card">
        <div class="zone-header" data-zone="zoneAutoBody">
          <div class="zone-title">⚡ 自动部署设置 <span class="zone-badge" id="autoStatusBadge">已关闭</span></div>
          <div class="zone-header-right">
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zoneAutoBody" class="zone-body">
          <div class="auto-row">
            <div class="auto-controls">
              <label style="display:flex; align-items:center; gap:6px; margin:0; cursor:pointer; color:#1e293b; font-weight:500;">
                <input type="checkbox" id="autoDeployEnabledSwitch"> 启用自动部署
              </label>
              <label class="auto-interval-box">
                <span>侦测频率（分钟）:</span>
                <input type="number" id="autoDetectIntervalInput" min="1" max="10080" value="30">
              </label>
            </div>
            <div class="auto-btn-group">
              <button id="btnSaveAutoSettings" type="button" class="btn-primary" style="padding: 7px 14px; font-size: 12.5px;">💾 保存设置</button>
              <button id="btnClearAutoPlans" type="button" class="btn-clear-plans">🗑 清空计划</button>
            </div>
          </div>
          <p id="autoLastCheckText" style="font-size:12px; color:#94a3b8; margin-top:8px; line-height: 1.5;">
            开启后将按设定频率自动侦测源变动并触发部署；默认侦测频率为 30 分钟。
          </p>
        </div>
      </div>

      <!-- ==================== 部署记录设置模块 ==================== -->
      <div class="zone-card" style="margin-bottom: 0;">
        <div class="zone-header" data-zone="zoneRecordSettingBody">
          <div class="zone-title">📋 部署记录设置 <span class="zone-badge" id="recordSettingBadge">上限 200 条 · 20条/页</span></div>
          <div class="zone-header-right">
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zoneRecordSettingBody" class="zone-body">
          <div class="auto-row">
            <div class="auto-controls">
              <label class="auto-interval-box" style="min-width: 220px;">
                <span>保存记录上限（0为不限制）:</span>
                <input type="number" id="maxDeployRecordsInput" min="0" max="100000" value="200">
              </label>
              <label class="auto-interval-box" style="min-width: 210px;">
                <span>默认分页条数:</span>
                <select id="defaultRecordPageSizeSelect" style="width: 110px; padding: 7px 8px; font-size: 13px; background: #fff;">
                  <option value="10">10条</option>
                  <option value="20" selected>20条</option>
                  <option value="50">50条</option>
                  <option value="100">100条</option>
                  <option value="all">全部</option>
                </select>
              </label>
            </div>
            <div class="auto-btn-group">
              <button id="btnSaveRecordSettings" type="button" class="btn-primary" style="padding: 7px 14px; font-size: 12.5px;">💾 保存设置</button>
            </div>
          </div>
          <p style="font-size:12px; color:#94a3b8; margin-top:8px; line-height: 1.5;">
            设置部署记录最大保留条数（填写 0 表示不限制记录总量）；同时可指定打开“部署记录”页面时的默认每页显示条数。
          </p>
        </div>
      </div>

      <!-- ==================== 缺省地址前缀模块 ==================== -->
      <div class="zone-card" style="margin-top: 16px; margin-bottom: 0;">
        <div class="zone-header" data-zone="zonePrefixBody">
          <div class="zone-title">🔗 缺省地址前缀 <span class="zone-badge" id="prefixCountBadge">0 个</span></div>
          <div class="zone-header-right">
            <span class="zone-arrow">▼</span>
          </div>
        </div>
        <div id="zonePrefixBody" class="zone-body">
          <div style="display:flex; align-items:center; gap:8px;">
            <select id="sysDefaultPrefixSelect" style="flex:1;">
              <option value="">（无缺省前缀）</option>
            </select>
            <button id="btnOpenPrefixModal" class="btn-primary" style="padding: 9px 14px; font-size: 13px; flex-shrink: 0;">⚙️ 设置</button>
          </div>
          <p style="font-size:12px; color:#94a3b8; margin-top:8px; line-height: 1.5;">
            部署时，若填写的源地址未以 http/https 开头，将自动在前面拼接当前选中的缺省前缀。<br>
            点击右侧“设置”可对前缀进行新增、修改、删除与排序；新增或保存前缀时，若末尾不是 "/" 将自动补充。
          </p>
        </div>
      </div>

      ${renderNavAndFooter("accounts")}
    </div>
  </div>

  <!-- 缺省地址前缀设置弹窗 -->
  <div id="prefixModal" class="modal">
    <div class="modal-content" style="max-width: 560px;">
      <h3 style="margin-bottom:14px; font-size:16px;">🔗 缺省地址前缀设置</h3>
      <div style="display:flex; gap:8px; margin-bottom:14px;">
        <input type="text" id="newPrefixInput" placeholder="输入前缀，如 https://raw.githubusercontent.com/用户/库/main（未填末尾/将自动补充）" style="flex:1;">
        <button id="btnAddPrefixItem" class="btn-primary" style="padding:0 14px; font-size:13px; flex-shrink:0;">➕ 添加</button>
      </div>
      <div id="prefixManageList" style="max-height: 300px; overflow-y: auto;"></div>
      <div style="display:flex; gap:10px; margin-top:18px;">
        <button id="btnSavePrefixModal" class="btn-primary" style="flex:1; padding:10px;">保存设置</button>
        <button id="btnCancelPrefixModal" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 第一区：服务器组编辑弹窗 -->
  <div id="editModal" class="modal">
    <div class="modal-content">
      <h3 id="modalTitle" style="margin-bottom:14px; font-size:16px;">编辑服务器组</h3>

      <!-- 服务器标识名称 + 服务器说明，两者平分宽度，不收起 -->
      <div class="id-desc-grid">
        <div class="form-group" style="margin-bottom:0;">
          <label>服务器标识名称</label>
          <input type="text" id="editIdentifier" placeholder="任意自定义名称">
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label>服务器说明</label>
          <input type="text" id="editDescription" placeholder="例如：主力节点 / 备用账号">
        </div>
      </div>

      <!-- 1. 账户信息（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="accInfoBody">
          <span>👤 账户信息</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="accInfoBody" class="sub-collapse-body">
          <div class="two-col-grid">
            <div class="form-group">
              <label>Cloudflare 登录账号</label>
              <input type="text" id="editCfAccount" placeholder="例如：name@example.com">
            </div>
            <div class="form-group">
              <label>Cloudflare 登录密码</label>
              <div class="pwd-wrap">
                <input type="password" id="editCfPassword" placeholder="输入 CF 登录密码">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
            </div>
          </div>
          <div class="two-col-grid">
            <div class="form-group">
              <label>对应邮箱登录密码</label>
              <div class="pwd-wrap">
                <input type="password" id="editEmailPassword" placeholder="输入邮箱密码">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
            </div>
            <div class="form-group">
              <label>Account ID</label>
              <input type="text" id="editAccountId" placeholder="例如：8ab2...c8d0">
            </div>
          </div>
          <div class="form-group">
            <label>API Key</label>
            <div class="pwd-wrap">
              <input type="password" id="editApiKey" placeholder="Global API Key（可选）">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>

          <!-- API Token 区 -->
          <div style="border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; background: #fff; margin-top: 8px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <label style="margin-bottom:0; color:#1e293b;">🔑 API Token 区 <span id="activeTokenNameLabel" class="zone-badge" style="margin-left:6px;">当前使用: 未设置</span></label>
              <button type="button" id="btnAddApiToken" class="add-btn" style="margin-top:0; padding:5px 10px; font-size:12px;">➕ 添加 Token</button>
            </div>
            <div id="apiTokenList"></div>
          </div>

          <!-- 绑定的域名区（默认收起） -->
          <div class="sub-inner-box">
            <div class="sub-inner-header" data-sub="boundDomainsBody">
              <span>🌐 绑定的域名区（勾选“显示”可在下方组项目域名中选用，默认收起）</span>
              <span class="sub-arrow">▼</span>
            </div>
            <div id="boundDomainsBody" class="sub-inner-body">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <span style="font-size:12px; color:#64748b;">可增删改、排序；勾选“显示”后在“域名设置”中可选为“使用”或“备用”。</span>
                <button type="button" id="btnAddBoundDomain" class="add-btn" style="margin-top:0; padding:5px 10px; font-size:12px;">➕ 添加域名</button>
              </div>
              <div id="boundDomainList"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- 2. 域名设置（原组项目域名 + CF域名合并，默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="domainSettingBody">
          <span>🌍 域名设置（组项目域名与 CF域名）</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="domainSettingBody" class="sub-collapse-body">
          <div class="form-group">
            <label style="color:#1e293b;">组项目域名（多选已勾选“显示”的域名为“使用”，未勾选为“备用”）</label>
            <div id="groupDomainSelectorBox" class="attach-box"></div>
          </div>
          <div class="form-group" style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:10px 12px; margin-bottom:0;">
            <label style="display:flex; align-items:center; cursor:pointer; color:#1e293b; margin-bottom:2px;">
              <input type="checkbox" id="editCfDomain"> CF域名
            </label>
            <div style="font-size:11px; color:#64748b; padding-left:22px;">选取后开启 CF 提供的 workers.dev 域名（Production 开启与 Preview 关闭），否则关闭 workers.dev 域名（Production 与 Preview 都关闭）。</div>
          </div>
        </div>
      </div>

      <!-- 3. 默认组环境变量（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="accEnvBody">
          <span>🧪 默认组环境变量 (ENV)</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="accEnvBody" class="sub-collapse-body">
          <div style="font-size:11px; color:#94a3b8; margin-bottom:8px;">会在常用部署页面自动加载</div>
          <div id="accEnvList" style="display:flex; flex-direction:column; gap:6px;"></div>
          <button type="button" id="btnAddAccEnv" class="add-btn" style="width:auto; margin-top:8px;">➕ 添加组变量</button>
        </div>
      </div>

      <!-- 4. 附加项目分组（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="attachGroupBodyWrap">
          <span>📦 附加项目分组</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="attachGroupBodyWrap" class="sub-collapse-body">
          <div style="font-size:11px; color:#94a3b8; margin-bottom:6px;">勾选分组全选组内项目，也可展开分组只勾选部分项目</div>
          <div id="attachGroupBox" class="attach-box"></div>
        </div>
      </div>

      <!-- 5. 附加 Worker 项目（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="attachWorkerBodyWrap">
          <span>🚀 附加 Worker 项目</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="attachWorkerBodyWrap" class="sub-collapse-body">
          <div id="attachWorkerBox" class="attach-box"></div>
        </div>
      </div>

      <!-- 6. 附加 Pages 项目（默认收起） -->
      <div class="sub-collapse">
        <div class="sub-collapse-header" data-sub="attachPageBodyWrap">
          <span>📄 附加 Pages 项目</span>
          <span class="sub-arrow">▼</span>
        </div>
        <div id="attachPageBodyWrap" class="sub-collapse-body">
          <div id="attachPageBox" class="attach-box"></div>
        </div>
      </div>

      <div class="form-group" style="margin-top:10px; display:flex; align-items:center; gap:18px; flex-wrap:wrap;">
        <label style="display:flex; align-items:center; cursor:pointer; margin-bottom:0;">
          <input type="checkbox" id="editAccountShow" checked> 在常用部署页显示此服务器组
        </label>
        <label id="editShowCfUsageWrap" style="display:none; align-items:center; cursor:pointer; margin-bottom:0; color:#047857;">
          <input type="checkbox" id="editShowCfUsage"> 显示cloudflare用量
        </label>
      </div>

      <div style="display:flex; gap:10px; margin-top:18px;">
        <button id="btnSave" class="btn-primary" style="flex:1; padding:10px;">保存</button>
        <button id="btnCancel" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 第二区 & 第三区：全局 Worker / Pages 项目配置弹窗 -->
  <div id="projModal" class="modal">
    <div class="modal-content" style="max-width: 620px;">
      <h3 id="projModalTitle" style="margin-bottom:15px; font-size:16px;">配置项目</h3>
      <div class="form-group"><label>项目名称（Worker 脚本名 / Pages 项目名）</label><input type="text" id="pName" placeholder="例如：my-app"></div>

      <div class="form-group" style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; background:#fafbfc;">
        <label style="color:#334155; margin-bottom:5px;">KV 绑定设置 (KV) <span style="font-size:11px;color:#94a3b8;font-weight:normal;">可绑定多个 KV 变量对应不同仓库，留空保留原有绑定</span></label>
        <div id="projKvList" style="display:flex; flex-direction:column; gap:6px;"></div>
        <button type="button" id="btnAddProjKv" class="add-btn" style="width:auto; margin-top:8px;">➕ 添加 KV</button>
      </div>

      <div class="form-group"><label id="pUrlLabel">代码源 / ZIP 地址</label><input type="text" id="pCodeUrl" placeholder="留空使用默认源，或填写相对路径/完整URL"></div>

      <div class="form-group" id="pSubdomainWrap">
        <label id="pSubdomainLabel">项目子域名设置（可选）</label>
        <input type="text" id="pSubdomain" placeholder="例如：abc（为空不绑定自定义域名；非空时与“使用”域名拼接为 abc.域名 绑定）">
      </div>

      <!-- Worker 项目专属：自动运行（Cron 触发器）设置，默认缩起 -->
      <div class="sub-collapse" id="pCronWrap" style="margin-bottom:12px; display:none;">
        <div class="sub-collapse-header" id="pCronHeader">
          <span>⏱️ 自动运行 <span id="pCronStatusTag" class="zone-badge" style="margin-left:6px;">未启用</span></span>
          <span class="sub-arrow" id="pCronArrow">▼</span>
        </div>
        <div id="pCronBody" class="sub-collapse-body">
          <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
            <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer; color:#1e293b; font-weight:500;">
              <input type="checkbox" id="pCronEnabled"> 启用
            </label>
            <div style="display:inline-flex; align-items:center; gap:6px; flex:1; min-width:200px;">
              <span style="font-size:12.5px; color:#475569; white-space:nowrap;">运行频率:</span>
              <input type="number" id="pCronValue" min="1" placeholder="输入数字" style="width:100px; padding:7px 8px;">
              <select id="pCronUnit" style="width:90px; padding:7px 8px;">
                <option value="minute">分钟</option>
                <option value="hour">小时</option>
                <option value="day">天</option>
                <option value="week">周</option>
                <option value="month">月</option>
                <option value="year">年</option>
              </select>
            </div>
          </div>
          <div style="font-size:11px; color:#64748b; margin-top:6px;">
            选择“启用”且运行频率非空时，部署 Worker 将自动向 Cloudflare Worker 触发器写入对应的 Cron 定时执行计划。
          </div>
        </div>
      </div>

      <div class="form-group" style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; background:#fafbfc;">
        <label style="color:#334155; margin-bottom:5px;">项目独立环境变量 (ENV) <span style="font-size:11px;color:#94a3b8;font-weight:normal;">同名变量优先覆盖组 ENV</span></label>
        <div id="projEnvList" style="display:flex; flex-direction:column; gap:6px;"></div>
        <button type="button" id="btnAddProjEnv" class="add-btn" style="width:auto; margin-top:8px;">➕ 添加项目变量</button>
      </div>

      <div class="form-group" style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
        <label style="display:flex; align-items:center; cursor:pointer; margin-bottom:0;"><input type="checkbox" id="pShow" checked> 在常用部署中启用显示</label>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" id="btnBindProjectGroup" class="add-btn" style="background:#f3e8ff; color:#6d28d9; border:1px solid #ddd6fe; margin-top:0;">🔗 绑定分组</button>
          <button type="button" id="btnToggleProjServerCard" class="add-btn" style="background:#eff6ff; color:#1d4ed8; border:1px solid #dbeafe; margin-top:0;">🖥️ 绑定服务器 <span id="projSrvArrow" style="font-size:11px;">▼</span></button>
        </div>
      </div>

      <!-- 编辑 Worker / Pages 项目：绑定服务器卡片（点击“绑定服务器”后展开，上下分区均默认缩起） -->
      <div id="projServerBindCard" class="srv-bind-card" style="display:none; margin-bottom:12px;">
        <div class="srv-bind-half">
          <div class="srv-bind-half-header" data-srv-body="projShownSrvBody">
            <span>👁️ 已设置为“显示”的服务器 <span id="projShownSrvCount" class="zone-badge">0</span></span>
            <span class="srv-half-arrow">▼</span>
          </div>
          <div id="projShownSrvBody" class="srv-bind-half-body"></div>
        </div>
        <div class="srv-bind-half">
          <div class="srv-bind-half-header" data-srv-body="projHiddenSrvBody">
            <span>🙈 已设置为“隐藏”的服务器 <span id="projHiddenSrvCount" class="zone-badge">0</span></span>
            <span class="srv-half-arrow">▼</span>
          </div>
          <div id="projHiddenSrvBody" class="srv-bind-half-body"></div>
        </div>
      </div>

      <div style="display:flex; gap:10px; margin-top:20px;">
        <button id="btnSaveProj" class="btn-primary" style="flex:1; padding:10px;">保存项目</button>
        <button id="btnCancelProj" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 项目弹窗内的“绑定分组”弹窗 -->
  <div id="bindGroupModal" class="modal" style="z-index: 1020;">
    <div class="modal-content" style="max-width: 480px;">
      <h3 style="margin-bottom:12px; font-size:16px;">🔗 绑定到项目分组</h3>
      <div style="font-size:12px; color:#64748b; margin-bottom:10px;">勾选既有分组进行绑定，也可输入新分组名称后点击“新建并勾选”。</div>
      <div style="display:flex; gap:8px; margin-bottom:12px;">
        <input type="text" id="newBindGroupNameInput" placeholder="输入新分组自定义名称..." style="flex:1;">
        <button type="button" id="btnCreateAndCheckGroup" class="btn-primary" style="padding:0 12px; font-size:12px; flex-shrink:0;">➕ 新建并勾选</button>
      </div>
      <div id="bindGroupChecklist" class="attach-box" style="max-height:220px;"></div>
      <div style="display:flex; gap:10px; margin-top:16px;">
        <button type="button" id="btnConfirmBindGroup" class="btn-primary" style="flex:1; padding:10px;">确定</button>
        <button type="button" id="btnCancelBindGroup" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 新建/编辑项目分组弹窗 -->
  <div id="groupEditorModal" class="modal">
    <div class="modal-content" style="max-width: 580px;">
      <h3 id="groupEditorTitle" style="margin-bottom:14px; font-size:16px;">📦 新建项目分组</h3>
      <div class="form-group">
        <label>分组自定义名称</label>
        <input type="text" id="grpNameInput" placeholder="例如：核心业务套件">
      </div>
      <div class="form-group">
        <label>🚀 绑定 Worker 项目（可多选，同一项目可同时属于多个分组）</label>
        <div id="grpWorkerSelectBox" class="attach-box"></div>
      </div>
      <div class="form-group">
        <label>📄 绑定 Pages 项目（可多选，同一项目可同时属于多个分组）</label>
        <div id="grpPageSelectBox" class="attach-box"></div>
      </div>

      <!-- 编辑项目分组：“绑定 Pages 项目”卡片外的下方增加“绑定服务器”卡片 -->
      <div class="form-group" style="margin-bottom:0;">
        <label>🖥️ 绑定服务器</label>
        <div id="grpServerBindCard" class="srv-bind-card" style="margin-top:0;">
          <div class="srv-bind-half">
            <div class="srv-bind-half-header" data-srv-body="grpShownSrvBody">
              <span>👁️ 已设置为“显示”的服务器 <span id="grpShownSrvCount" class="zone-badge">0</span></span>
              <span class="srv-half-arrow">▼</span>
            </div>
            <div id="grpShownSrvBody" class="srv-bind-half-body"></div>
          </div>
          <div class="srv-bind-half">
            <div class="srv-bind-half-header" data-srv-body="grpHiddenSrvBody">
              <span>🙈 已设置为“隐藏”的服务器 <span id="grpHiddenSrvCount" class="zone-badge">0</span></span>
              <span class="srv-half-arrow">▼</span>
            </div>
            <div id="grpHiddenSrvBody" class="srv-bind-half-body"></div>
          </div>
        </div>
      </div>

      <div style="display:flex; gap:10px; margin-top:18px;">
        <button type="button" id="btnSaveGroupEditor" class="btn-primary" style="flex:1; padding:10px;">保存分组</button>
        <button type="button" id="btnCancelGroupEditor" class="btn-danger" style="flex:1; padding:10px; background:#f1f5f9; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 恢复备份弹窗 -->
  <div id="restoreModal" class="modal">
    <div class="modal-content" style="max-width: 400px;">
      <h3 style="margin-bottom:15px; font-size:16px;">📂 选择备份进行恢复</h3>
      <div class="form-group">
        <select id="backupSelect"></select>
        <small style="color:#e74c3c; display:block; margin-top:8px;">警告：恢复将覆盖当前所有配置！</small>
      </div>
      <div style="display:flex; gap:10px; margin-top:15px;">
        <button id="btnConfirmRestore" class="btn-primary" style="background:#f59e0b; flex:1;">确认恢复</button>
        <button id="btnCancelRestore" class="btn-danger" style="background:#f1f5f9; color:#475569; flex:1;">取消</button>
      </div>
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    const ICONS = ${JSON.stringify(ICONS)};
    const EYE_CLOSED = ${JSON.stringify(EYE_CLOSED_SVG)};
    let accounts = [];
    let workerProjects = [];
    let pageProjects = [];
    let projectGroups = [];
    let sysDefaultPrefix = "";
    let prefixList = [];
    let draftPrefixes = [];
    let autoDeploySettings = { enabled: false, intervalMinutes: 30, lastCheckTimeStr: '' };
    let editingIdentifier = null;
    let editingProjType = 'worker';
    let editingProjId = null;
    let editingGroupId = null;
    let pendingGroupIdsForCurrentProj = null;

    // 弹窗内编辑中的 Token 与 绑定域名 草稿
    let draftTokens = [];
    let draftBoundDomains = [];
    let draftSelectedDomains = [];

    const collapseState = {
      zone1Body: false,
      zone2Body: false,
      zone3Body: false,
      zoneGroupBody: false,
      zoneAutoBody: false,
      zonePrefixBody: false,
      zoneRecordSettingBody: false,
      hiddenWorker: false,
      hiddenPage: false,
      pgrpExpanded: {}
    };

    function resetModalCollapsesToDefaultCollapsed() {
      document.querySelectorAll('#editModal .sub-collapse-body, #editModal .sub-inner-body').forEach(el => {
        el.classList.remove('active');
      });
      document.querySelectorAll('#editModal .sub-collapse-header .sub-arrow, #editModal .sub-inner-header .sub-arrow').forEach(ar => {
        ar.textContent = '▼';
      });
    }

    document.querySelectorAll('#editModal .sub-collapse-header').forEach(h => {
      h.addEventListener('click', function () {
        const body = document.getElementById(this.dataset.sub);
        if (!body) return;
        const next = !body.classList.contains('active');
        body.classList.toggle('active', next);
        const ar = this.querySelector('.sub-arrow');
        if (ar) ar.textContent = next ? '▲' : '▼';
      });
    });

    document.querySelectorAll('#editModal .sub-inner-header').forEach(h => {
      h.addEventListener('click', function () {
        const body = document.getElementById(this.dataset.sub);
        if (!body) return;
        const next = !body.classList.contains('active');
        body.classList.toggle('active', next);
        const ar = this.querySelector('.sub-arrow');
        if (ar) ar.textContent = next ? '▲' : '▼';
      });
    });

    function ensureTrailingSlash(val) {
      const s = String(val || '').trim();
      if (!s) return '';
      return s.endsWith('/') ? s : s + '/';
    }

    function setZoneExpanded(zoneId, expanded) {
      const body = document.getElementById(zoneId);
      const header = document.querySelector('.zone-header[data-zone="' + zoneId + '"]');
      if (!body || !header) return;
      collapseState[zoneId] = expanded;
      if (expanded) {
        body.classList.add('active');
        header.querySelector('.zone-arrow').textContent = '▲';
      } else {
        body.classList.remove('active');
        header.querySelector('.zone-arrow').textContent = '▼';
      }
    }

    document.querySelectorAll('.zone-header').forEach(header => {
      header.addEventListener('click', function (e) {
        if (e.target.closest('button')) return;
        const zoneId = this.dataset.zone;
        setZoneExpanded(zoneId, !collapseState[zoneId]);
      });
    });

    /* 绑定服务器上下分区折叠绑定（默认缩起，点击展开） */
    document.querySelectorAll('.srv-bind-half-header').forEach(h => {
      h.addEventListener('click', function () {
        const body = document.getElementById(this.dataset.srvBody);
        if (!body) return;
        const next = !body.classList.contains('active');
        body.classList.toggle('active', next);
        const ar = this.querySelector('.srv-half-arrow');
        if (ar) ar.textContent = next ? '▲' : '▼';
      });
    });

    function resetServerHalvesCollapsed(shownBodyId, hiddenBodyId) {
      [shownBodyId, hiddenBodyId].forEach(id => {
        const b = document.getElementById(id);
        if (b) b.classList.remove('active');
        const h = document.querySelector('.srv-bind-half-header[data-srv-body="' + id + '"]');
        if (h) {
          const ar = h.querySelector('.srv-half-arrow');
          if (ar) ar.textContent = '▼';
        }
      });
    }

    function renderServerBindHalves(shownBodyId, hiddenBodyId, shownCountId, hiddenCountId, cbClass, checkedSet) {
      const shownAccs = accounts.filter(a => a.show !== false);
      const hiddenAccs = accounts.filter(a => a.show === false);

      const sBadge = document.getElementById(shownCountId);
      const hBadge = document.getElementById(hiddenCountId);
      if (sBadge) sBadge.textContent = shownAccs.length + ' 组';
      if (hBadge) hBadge.textContent = hiddenAccs.length + ' 组';

      const sBox = document.getElementById(shownBodyId);
      if (sBox) {
        if (!shownAccs.length) {
          sBox.innerHTML = '<div style="color:#94a3b8; font-size:12px;">暂无设置为“显示”的服务器</div>';
        } else {
          sBox.innerHTML = '<div class="attach-grid">' + shownAccs.map(acc => {
            const chk = checkedSet.has(acc.identifier) ? 'checked' : '';
            const desc = acc.description ? (' · ' + acc.description) : '';
            return '<label class="attach-item"><input type="checkbox" class="' + cbClass + '" value="' + escapeHtml(acc.identifier) + '" ' + chk + '> <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(acc.identifier + desc) + '</span></label>';
          }).join('') + '</div>';
        }
      }

      const hBox = document.getElementById(hiddenBodyId);
      if (hBox) {
        if (!hiddenAccs.length) {
          hBox.innerHTML = '<div style="color:#94a3b8; font-size:12px;">暂无设置为“隐藏”的服务器</div>';
        } else {
          hBox.innerHTML = '<div class="attach-grid">' + hiddenAccs.map(acc => {
            const chk = checkedSet.has(acc.identifier) ? 'checked' : '';
            const desc = acc.description ? (' · ' + acc.description) : '';
            return '<label class="attach-item"><input type="checkbox" class="' + cbClass + '" value="' + escapeHtml(acc.identifier) + '" ' + chk + '> <span style="color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(acc.identifier + desc) + '</span></label>';
          }).join('') + '</div>';
        }
      }
    }

    async function persistAccountsBatch(identifiersToUpdate) {
      const targets = accounts.filter(a => identifiersToUpdate.includes(a.identifier));
      for (const acc of targets) {
        await fetch('/api/accounts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...acc, originalIdentifier: acc.identifier })
        });
      }
    }

    function renderAutoDeployUI() {
      const enabled = autoDeploySettings.enabled === true;
      const mins = autoDeploySettings.intervalMinutes || 30;
      document.getElementById('autoDeployEnabledSwitch').checked = enabled;
      document.getElementById('autoDetectIntervalInput').value = mins;
      const badge = document.getElementById('autoStatusBadge');
      if (badge) {
        badge.textContent = enabled ? ('已开启 · ' + mins + '分') : '已关闭';
      }
      const tip = document.getElementById('autoLastCheckText');
      if (tip) {
        tip.textContent = autoDeploySettings.lastCheckTimeStr
          ? ('上次侦测时间：' + autoDeploySettings.lastCheckTimeStr)
          : '开启后将按设定频率自动侦测源变动并触发部署；默认侦测频率为 30 分钟。';
      }
    }

    document.getElementById('btnSaveAutoSettings').addEventListener('click', async function (e) {
      e.stopPropagation();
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
        renderAutoDeployUI();
        alert('✅ 自动部署设置已保存！');
      } else {
        alert('❌ 保存失败: ' + (data.error || '未知错误'));
      }
    });

    function renderPrefixDropdown() {
      const sel = document.getElementById('sysDefaultPrefixSelect');
      const badge = document.getElementById('prefixCountBadge');
      if (badge) badge.textContent = prefixList.length + ' 个';
      if (!sel) return;
      sel.innerHTML = '<option value="">（无缺省前缀）</option>';
      prefixList.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p;
        opt.textContent = p;
        if (p === sysDefaultPrefix) opt.selected = true;
        sel.appendChild(opt);
      });
    }

    async function loadAccounts() {
      const [accRes, autoRes] = await Promise.all([
        fetch('/api/accounts'),
        fetch('/api/autodeploy').catch(() => null)
      ]);
      const data = await accRes.json();
      if (data.success) {
        accounts = data.accounts || [];
        workerProjects = data.workerProjects || [];
        pageProjects = data.pageProjects || [];
        projectGroups = Array.isArray(data.projectGroups) ? data.projectGroups : [];
        prefixList = Array.isArray(data.prefixes) ? data.prefixes.map(ensureTrailingSlash).filter(Boolean) : [];
        sysDefaultPrefix = ensureTrailingSlash(data.defaultPrefix || "");
        if (sysDefaultPrefix && !prefixList.includes(sysDefaultPrefix)) {
          prefixList.unshift(sysDefaultPrefix);
        }
        renderPrefixDropdown();
        const maxRecVal = Number.isInteger(data.maxDeployRecords) ? data.maxDeployRecords : 200;
        const defPageVal = data.defaultRecordPageSize !== undefined ? String(data.defaultRecordPageSize) : '20';
        const maxRecInput = document.getElementById('maxDeployRecordsInput');
        const defPageSel = document.getElementById('defaultRecordPageSizeSelect');
        if (maxRecInput) maxRecInput.value = maxRecVal;
        if (defPageSel) defPageSel.value = defPageVal;
        updateRecordSettingBadge(maxRecVal, defPageVal);
        renderAll();
      }
      if (autoRes && autoRes.ok) {
        const autoData = await autoRes.json();
        if (autoData.success) {
          autoDeploySettings = {
            enabled: autoData.enabled === true,
            intervalMinutes: autoData.intervalMinutes || 30,
            lastCheckTimeStr: autoData.lastCheckTimeStr || ''
          };
          renderAutoDeployUI();
        }
      }
    }

    async function saveAccountsOrder() {
      await fetch('/api/accounts/reorder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accounts }) });
      renderAccounts();
    }

    async function saveGlobalProjectsToServer() {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workerProjects, pageProjects, projectGroups })
      });
      return await res.json();
    }

    function escapeHtml(text) { const div = document.createElement('div'); div.textContent = text || ''; return div.innerHTML; }
    function moveArrItem(arr, idx, dir) { const t = idx + dir; if (t < 0 || t >= arr.length) return false; [arr[idx], arr[t]] = [arr[t], arr[idx]]; return true; }

    function getProjectKvList(p) {
      if (Array.isArray(p.kvs) && p.kvs.length > 0) {
        return p.kvs.filter(k => k && (k.name || k.binding)).map(k => ({
          binding: String(k.binding || '').trim(),
          name: String(k.name || '').trim(),
          action: k.action === 'clear' ? 'clear' : 'keep'
        }));
      }
      if ((p.kvName && p.kvName.trim()) || (p.kvBinding && p.kvBinding.trim())) {
        return [{
          binding: String(p.kvBinding || '').trim(),
          name: String(p.kvName || '').trim(),
          action: p.kvAction === 'clear' ? 'clear' : 'keep'
        }];
      }
      return [];
    }

    function getAccUsedDomainsDisplay(acc) {
      const allDomObjs = Array.isArray(acc.customDomains) ? acc.customDomains : [];
      const visibleSet = new Set(allDomObjs.filter(d => d && d.show === true && d.domain).map(d => d.domain.trim().toLowerCase()));
      const selected = Array.isArray(acc.selectedDomains) ? acc.selectedDomains : [];
      const used = selected.map(s => String(s || '').trim().toLowerCase()).filter(d => d && visibleSet.has(d));
      if (used.length > 0) return used;
      if (acc.domain) return String(acc.domain).split(/[,，;；\\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
      return [];
    }

    function getAccActiveTokenName(acc) {
      if (Array.isArray(acc.apiTokens) && acc.apiTokens.length > 0) {
        const act = acc.apiTokens.find(t => t.active) || acc.apiTokens[0];
        return act ? (act.name || '未命名 Token') : '未设置';
      }
      return acc.token ? '默认 Token' : '未设置';
    }

    function renderAll() {
      document.getElementById('zone1Count').textContent = accounts.length + ' 组';
      document.getElementById('zone2Count').textContent = workerProjects.length + ' 项';
      document.getElementById('zone3Count').textContent = pageProjects.length + ' 项';
      document.getElementById('zoneGroupCount').textContent = projectGroups.length + ' 组';
      renderAccounts();
      renderGlobalProjects('worker');
      renderGlobalProjects('page');
      renderProjectGroups();
    }

    // ==================== 渲染第一区：服务器组 ====================
    function renderAccounts() {
      const container = document.getElementById('accountList');
      container.innerHTML = '';
      if (accounts.length === 0) { container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:10px 0;">暂无服务器组，请点击右上角添加。</p>'; return; }

      accounts.forEach((acc, accIdx) => {
        const div = document.createElement('div'); div.className = 'account-item';
        const hideTag = acc.show === false ? '<span style="color:#ef4444;font-size:12px;font-weight:normal;">[隐藏]</span>' : '';
        const descTag = acc.description ? '<span class="tag-pill">' + escapeHtml(acc.description) + '</span>' : '';
        const usedDomains = getAccUsedDomainsDisplay(acc);
        const domainTag = usedDomains.length > 0 ? '<span class="tag-pill domain">使用: ' + escapeHtml(usedDomains.join(', ')) + '</span>' : '';
        const cfTag = acc.cfDomain === true
          ? '<span class="tag-pill cf-on">CF域名: 开启(Prod开/Prev关)</span>'
          : '<span class="tag-pill cf-off">CF域名: 关闭</span>';
        const disUp = accIdx === 0 ? 'disabled' : '', disDn = accIdx === accounts.length - 1 ? 'disabled' : '';

        const attachedW = (acc.attachedWorkers || []).map(id => workerProjects.find(w => w.id === id)).filter(Boolean);
        const attachedP = (acc.attachedPages || []).map(id => pageProjects.find(p => p.id === id)).filter(Boolean);

        let htmlStr = '<div class="account-header">' +
          '<div class="account-header-left"><h3>' + escapeHtml(acc.identifier) + '</h3>' + descTag + hideTag + domainTag + cfTag + '</div>' +
          '<div class="account-header-right">' +
            '<button class="btn-icon move-acc-up" ' + disUp + ' data-idx="' + accIdx + '">' + ICONS.up + '</button>' +
            '<button class="btn-icon move-acc-down" ' + disDn + ' data-idx="' + accIdx + '">' + ICONS.down + '</button>' +
            '<button class="btn-icon edit-btn" data-id="' + escapeHtml(acc.identifier) + '" style="color:var(--primary)">' + ICONS.edit + '</button>' +
            '<button class="btn-icon delete-btn" data-id="' + escapeHtml(acc.identifier) + '" style="color:#ef4444">' + ICONS.del + '</button>' +
            '<span class="arrow" style="color:#94a3b8; font-size:12px; margin-left:8px;">▼</span>' +
          '</div></div><div class="project-list">';

        let summaryHtml = '<div style="font-size:12px; color:#64748b; margin-bottom:6px;">' +
          '<b>Account ID:</b> ' + escapeHtml(acc.accountId) +
          ' | <b>使用 Token:</b> ' + escapeHtml(getAccActiveTokenName(acc)) +
          (acc.cfAccount ? ' | <b>CF账号:</b> ' + escapeHtml(acc.cfAccount) : '') +
          ' | <b>使用域名:</b> ' + escapeHtml(usedDomains.join(', ') || '未设置') +
          ' | <b>CF域名:</b> ' + (acc.cfDomain === true ? '开启 (Production 开 / Preview 关)' : '关闭 (Production 关 / Preview 关)') +
        '</div>';
        summaryHtml += '<div style="margin-bottom:6px;"><span style="font-size:12px; color:#475569; font-weight:500;">已附加 Workers (' + attachedW.length + ')：</span>' +
          (attachedW.length ? attachedW.map(w => '<span class="tag-pill worker">' + escapeHtml(w.name) + (w.subdomain ? ' (' + escapeHtml(w.subdomain) + ')' : '') + '</span>').join('') : '<span style="font-size:12px;color:#94a3b8;">无</span>') + '</div>';
        summaryHtml += '<div><span style="font-size:12px; color:#475569; font-weight:500;">已附加 Pages (' + attachedP.length + ')：</span>' +
          (attachedP.length ? attachedP.map(p => '<span class="tag-pill page">' + escapeHtml(p.name) + (p.subdomain ? ' (' + escapeHtml(p.subdomain) + ')' : '') + '</span>').join('') : '<span style="font-size:12px;color:#94a3b8;">无</span>') + '</div>';

        htmlStr += summaryHtml + '</div>';
        div.innerHTML = htmlStr;
        container.appendChild(div);
      });

      document.querySelectorAll('#accountList .account-header').forEach(h => h.addEventListener('click', function (e) {
        if (e.target.closest('.cf-usage-box')) return;
        if (e.target.closest('button')) return;
        const list = this.nextElementSibling;
        list.classList.toggle('active');
        const arrow = this.querySelector('.arrow');
        if (arrow) arrow.textContent = list.classList.contains('active') ? '▲' : '▼';
      }));
      document.querySelectorAll('.move-acc-up').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); if (moveArrItem(accounts, parseInt(b.dataset.idx), -1)) saveAccountsOrder(); }));
      document.querySelectorAll('.move-acc-down').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); if (moveArrItem(accounts, parseInt(b.dataset.idx), 1)) saveAccountsOrder(); }));
      document.querySelectorAll('.edit-btn').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); openEditAccount(b.dataset.id); }));
      document.querySelectorAll('.delete-btn').forEach(b => b.addEventListener('click', async e => {
        e.stopPropagation(); if (confirm('删除服务器组 ' + b.dataset.id + '？')) { await fetch('/api/accounts?identifier=' + encodeURIComponent(b.dataset.id), { method: 'DELETE' }); loadAccounts(); }
      }));
    }

    function buildProjectDetailElement(p, originalIdx, totalLen, type) {
      const hTag = p.show === false ? '<span style="color:#ef4444">[隐藏]</span> ' : '';
      const kvList = getProjectKvList(p);
      const kvInfo = kvList.length > 0
        ? ('KV: ' + kvList.map(k => (k.binding || '(原KV变量)') + ' -> ' + (k.name || '(未填仓库)') + (k.action === 'clear' ? '(清)' : '')).join(' ; '))
        : '保留原KV关系';
      const subInfo = p.subdomain ? (' | 子域: <span style="color:#10b981;">' + escapeHtml(p.subdomain) + '</span>') : '';
      const envCount = (p.envs || []).filter(e => e.name).length;
      const envInfo = envCount > 0 ? (' | 独立ENV: ' + envCount + '项') : '';
      const boundGroupNames = projectGroups
        .filter(g => (type === 'worker' ? (g.workerIds || []).includes(p.id) : (g.pageIds || []).includes(p.id)))
        .map(g => g.name);
      const grpInfo = boundGroupNames.length > 0 ? (' | 分组: ' + boundGroupNames.join(', ')) : '';
      const boundSrvNames = accounts
        .filter(a => (type === 'worker' ? (a.attachedWorkers || []).includes(p.id) : (a.attachedPages || []).includes(p.id)))
        .map(a => a.identifier);
      const srvInfo = boundSrvNames.length > 0 ? (' | 服务器: ' + boundSrvNames.join(', ')) : '';
      const uDis = originalIdx === 0 ? 'disabled' : '', dDis = originalIdx === totalLen - 1 ? 'disabled' : '';

      const div = document.createElement('div');
      div.className = 'project-detail';
      div.innerHTML =
        '<div class="project-detail-info">' + hTag + '<b>' + escapeHtml(p.name) + '</b><br>' +
          '<span style="font-size:11px;">' + escapeHtml(kvInfo) + subInfo + envInfo + escapeHtml(grpInfo) + escapeHtml(srvInfo) + ' | 源: ' + escapeHtml(p.codeUrl || '默认') + '</span>' +
        '</div>' +
        '<div class="project-detail-actions">' +
          '<button class="btn-icon p-up" ' + uDis + ' data-type="' + type + '" data-idx="' + originalIdx + '">' + ICONS.up + '</button>' +
          '<button class="btn-icon p-dn" ' + dDis + ' data-type="' + type + '" data-idx="' + originalIdx + '">' + ICONS.down + '</button>' +
          '<button class="btn-icon p-edit" data-type="' + type + '" data-id="' + escapeHtml(p.id) + '" style="color:var(--primary)">' + ICONS.edit + '</button>' +
          '<button class="btn-icon p-del" data-type="' + type + '" data-id="' + escapeHtml(p.id) + '" style="color:#ef4444">' + ICONS.del + '</button>' +
        '</div>';
      return div;
    }

    // ==================== 渲染第二区 & 第三区：全局项目列表 ====================
    function renderGlobalProjects(type) {
      const list = type === 'worker' ? workerProjects : pageProjects;
      const container = document.getElementById(type === 'worker' ? 'globalWorkerList' : 'globalPageList');
      container.innerHTML = '';

      if (!list || list.length === 0) {
        container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:10px 0;">暂无项目，请点击右上角新增。</p>';
        return;
      }

      const visibleItems = [];
      const hiddenItems = [];
      list.forEach((p, idx) => {
        if (p.show === false) hiddenItems.push({ p, idx });
        else visibleItems.push({ p, idx });
      });

      if (visibleItems.length === 0) {
        const emptyTip = document.createElement('p');
        emptyTip.style.cssText = 'text-align:center; color:#94a3b8; font-size:12px; margin:6px 0;';
        emptyTip.textContent = '暂无启用显示的项目';
        container.appendChild(emptyTip);
      } else {
        visibleItems.forEach(({ p, idx }) => {
          container.appendChild(buildProjectDetailElement(p, idx, list.length, type));
        });
      }

      if (hiddenItems.length > 0) {
        const stateKey = type === 'worker' ? 'hiddenWorker' : 'hiddenPage';
        const isExpanded = !!collapseState[stateKey];

        const wrap = document.createElement('div');
        wrap.className = 'hidden-proj-wrapper';

        const header = document.createElement('div');
        header.className = 'hidden-proj-header';
        header.innerHTML = '<span>🙈 隐藏的项目 (' + hiddenItems.length + ')</span><span class="h-arrow">' + (isExpanded ? '▲' : '▼') + '</span>';

        const body = document.createElement('div');
        body.className = 'hidden-proj-body' + (isExpanded ? ' active' : '');

        hiddenItems.forEach(({ p, idx }) => {
          body.appendChild(buildProjectDetailElement(p, idx, list.length, type));
        });

        header.addEventListener('click', () => {
          const next = !body.classList.contains('active');
          collapseState[stateKey] = next;
          body.classList.toggle('active', next);
          header.querySelector('.h-arrow').textContent = next ? '▲' : '▼';
        });

        wrap.appendChild(header);
        wrap.appendChild(body);
        container.appendChild(wrap);
      }

      container.querySelectorAll('.p-up').forEach(b => b.addEventListener('click', async () => {
        const arr = b.dataset.type === 'worker' ? workerProjects : pageProjects;
        if (moveArrItem(arr, parseInt(b.dataset.idx), -1)) { await saveGlobalProjectsToServer(); renderAll(); }
      }));
      container.querySelectorAll('.p-dn').forEach(b => b.addEventListener('click', async () => {
        const arr = b.dataset.type === 'worker' ? workerProjects : pageProjects;
        if (moveArrItem(arr, parseInt(b.dataset.idx), 1)) { await saveGlobalProjectsToServer(); renderAll(); }
      }));
      container.querySelectorAll('.p-edit').forEach(b => b.addEventListener('click', () => openProjModal(b.dataset.type, b.dataset.id)));
      container.querySelectorAll('.p-del').forEach(b => b.addEventListener('click', async () => {
        if (!confirm('确认删除此全局项目配置？')) return;
        const id = b.dataset.id;
        if (b.dataset.type === 'worker') {
          workerProjects = workerProjects.filter(w => w.id !== id);
          projectGroups.forEach(g => { g.workerIds = (g.workerIds || []).filter(x => x !== id); });
        } else {
          pageProjects = pageProjects.filter(p => p.id !== id);
          projectGroups.forEach(g => { g.pageIds = (g.pageIds || []).filter(x => x !== id); });
        }
        await saveGlobalProjectsToServer();
        renderAll();
      }));
    }

    // ==================== 渲染项目分组设置区 ====================
    function isGroupAllSelectedInEditor(grp) {
      const wIds = grp.workerIds || [];
      const pIds = grp.pageIds || [];
      const total = wIds.length + pIds.length;
      if (total === 0) return false;
      const wChecked = wIds.every(id => {
        const cb = document.querySelector('.pgrp-item-cb[data-grp-id="' + grp.id + '"][data-type="worker"][data-proj-id="' + id + '"]');
        return cb && cb.checked;
      });
      const pChecked = pIds.every(id => {
        const cb = document.querySelector('.pgrp-item-cb[data-grp-id="' + grp.id + '"][data-type="page"][data-proj-id="' + id + '"]');
        return cb && cb.checked;
      });
      return wChecked && pChecked;
    }

    function renderProjectGroups() {
      const container = document.getElementById('projectGroupList');
      container.innerHTML = '';
      if (!projectGroups || projectGroups.length === 0) {
        container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:10px 0;">暂无项目分组，点击右上角“新建分组”或前往项目设置中“绑定分组”。</p>';
        return;
      }

      projectGroups.forEach((grp, gIdx) => {
        const isExpanded = !!collapseState.pgrpExpanded[grp.id];
        const wList = (grp.workerIds || []).map(id => workerProjects.find(w => w.id === id)).filter(Boolean);
        const pList = (grp.pageIds || []).map(id => pageProjects.find(p => p.id === id)).filter(Boolean);
        const disUp = gIdx === 0 ? 'disabled' : '';
        const disDn = gIdx === projectGroups.length - 1 ? 'disabled' : '';

        const card = document.createElement('div');
        card.className = 'pgrp-card';

        let chipsHtml = '';
        if (wList.length === 0 && pList.length === 0) {
          chipsHtml = '<div style="font-size:12px; color:#94a3b8;">当前分组暂未绑定项目</div>';
        } else {
          chipsHtml = '<div class="pgrp-bound-list">' +
            wList.map(w =>
              '<span class="bound-chip">' +
                '<input type="checkbox" class="pgrp-item-cb" data-grp-id="' + escapeHtml(grp.id) + '" data-type="worker" data-proj-id="' + escapeHtml(w.id) + '">' +
                '<span>🚀 ' + escapeHtml(w.name) + '</span>' +
                '<span class="unbind-x" data-grp-id="' + escapeHtml(grp.id) + '" data-type="worker" data-proj-id="' + escapeHtml(w.id) + '" title="解除绑定（不删除项目）">×</span>' +
              '</span>'
            ).join('') +
            pList.map(p =>
              '<span class="bound-chip">' +
                '<input type="checkbox" class="pgrp-item-cb" data-grp-id="' + escapeHtml(grp.id) + '" data-type="page" data-proj-id="' + escapeHtml(p.id) + '">' +
                '<span>📄 ' + escapeHtml(p.name) + '</span>' +
                '<span class="unbind-x" data-grp-id="' + escapeHtml(grp.id) + '" data-type="page" data-proj-id="' + escapeHtml(p.id) + '" title="解除绑定（不删除项目）">×</span>' +
              '</span>'
            ).join('') +
          '</div>';
        }

        const availWorkers = workerProjects.filter(w => !(grp.workerIds || []).includes(w.id));
        const availPages = pageProjects.filter(p => !(grp.pageIds || []).includes(p.id));
        let addBindHtml = '';
        if (availWorkers.length > 0 || availPages.length > 0) {
          let opts = '<option value="">选择要绑定的既有项目...</option>';
          availWorkers.forEach(w => { opts += '<option value="worker:' + escapeHtml(w.id) + '">[Worker] ' + escapeHtml(w.name) + '</option>'; });
          availPages.forEach(p => { opts += '<option value="page:' + escapeHtml(p.id) + '">[Pages] ' + escapeHtml(p.name) + '</option>'; });
          addBindHtml =
            '<div style="display:flex; gap:8px; margin-top:10px; align-items:center;">' +
              '<select class="pgrp-add-select" data-grp-id="' + escapeHtml(grp.id) + '" style="flex:1; padding:7px 10px; font-size:12px;">' + opts + '</select>' +
              '<button type="button" class="btn-primary pgrp-add-bind-btn" data-grp-id="' + escapeHtml(grp.id) + '" style="padding:7px 12px; font-size:12px; flex-shrink:0;">➕ 添加绑定</button>' +
            '</div>';
        }

        card.innerHTML =
          '<div class="pgrp-header" data-grp-id="' + escapeHtml(grp.id) + '">' +
            '<div class="pgrp-header-left">' +
              '<input type="checkbox" class="pgrp-select-all-cb" data-grp-id="' + escapeHtml(grp.id) + '" title="全选/取消全选组内项目">' +
              '<span class="pgrp-name-text">' + escapeHtml(grp.name) + '</span>' +
              '<span class="tag-pill grp">' + (wList.length + pList.length) + ' 项</span>' +
            '</div>' +
            '<div class="pgrp-header-right">' +
              '<button type="button" class="btn-icon pgrp-up" ' + disUp + ' data-idx="' + gIdx + '">' + ICONS.up + '</button>' +
              '<button type="button" class="btn-icon pgrp-dn" ' + disDn + ' data-idx="' + gIdx + '">' + ICONS.down + '</button>' +
              '<button type="button" class="btn-icon pgrp-edit" data-id="' + escapeHtml(grp.id) + '" style="color:var(--primary)">' + ICONS.edit + '</button>' +
              '<button type="button" class="btn-icon pgrp-del" data-id="' + escapeHtml(grp.id) + '" style="color:#ef4444">' + ICONS.del + '</button>' +
              '<span class="pgrp-arrow" style="color:#94a3b8; font-size:12px; margin-left:6px;">' + (isExpanded ? '▲' : '▼') + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="pgrp-body' + (isExpanded ? ' active' : '') + '">' +
            chipsHtml +
            addBindHtml +
          '</div>';

        container.appendChild(card);
      });

      container.querySelectorAll('.pgrp-header').forEach(h => {
        h.addEventListener('click', function (e) {
          if (e.target.closest('button') || e.target.tagName === 'INPUT') return;
          const grpId = this.dataset.grpId;
          const next = !collapseState.pgrpExpanded[grpId];
          collapseState.pgrpExpanded[grpId] = next;
          this.nextElementSibling.classList.toggle('active', next);
          const ar = this.querySelector('.pgrp-arrow');
          if (ar) ar.textContent = next ? '▲' : '▼';
        });
      });

      container.querySelectorAll('.pgrp-select-all-cb').forEach(cb => {
        cb.addEventListener('change', function (e) {
          e.stopPropagation();
          const grpId = this.dataset.grpId;
          const card = this.closest('.pgrp-card');
          const body = card.querySelector('.pgrp-body');
          if (this.checked && body) {
            collapseState.pgrpExpanded[grpId] = true;
            body.classList.add('active');
            const ar = card.querySelector('.pgrp-arrow');
            if (ar) ar.textContent = '▲';
          }
          card.querySelectorAll('.pgrp-item-cb').forEach(icb => { icb.checked = this.checked; });
        });
      });

      container.querySelectorAll('.pgrp-item-cb').forEach(icb => {
        icb.addEventListener('change', function () {
          const grpId = this.dataset.grpId;
          const grp = projectGroups.find(g => g.id === grpId);
          const selAll = this.closest('.pgrp-card').querySelector('.pgrp-select-all-cb');
          if (grp && selAll) {
            selAll.checked = isGroupAllSelectedInEditor(grp);
          }
        });
      });

      container.querySelectorAll('.unbind-x').forEach(x => {
        x.addEventListener('click', async function (e) {
          e.stopPropagation();
          const grpId = this.dataset.grpId;
          const type = this.dataset.type;
          const projId = this.dataset.projId;
          const grp = projectGroups.find(g => g.id === grpId);
          if (!grp) return;
          if (type === 'worker') grp.workerIds = (grp.workerIds || []).filter(id => id !== projId);
          else grp.pageIds = (grp.pageIds || []).filter(id => id !== projId);
          await saveGlobalProjectsToServer();
          renderAll();
        });
      });

      container.querySelectorAll('.pgrp-add-bind-btn').forEach(btn => {
        btn.addEventListener('click', async function () {
          const grpId = this.dataset.grpId;
          const sel = this.previousElementSibling;
          const val = sel ? sel.value : '';
          if (!val) return alert('请先选择要绑定的项目');
          const [type, projId] = val.split(':');
          const grp = projectGroups.find(g => g.id === grpId);
          if (!grp) return;
          if (type === 'worker') {
            if (!Array.isArray(grp.workerIds)) grp.workerIds = [];
            if (!grp.workerIds.includes(projId)) grp.workerIds.push(projId);
          } else {
            if (!Array.isArray(grp.pageIds)) grp.pageIds = [];
            if (!grp.pageIds.includes(projId)) grp.pageIds.push(projId);
          }
          collapseState.pgrpExpanded[grpId] = true;
          await saveGlobalProjectsToServer();
          renderAll();
        });
      });

      container.querySelectorAll('.pgrp-up').forEach(b => b.addEventListener('click', async e => {
        e.stopPropagation();
        if (moveArrItem(projectGroups, parseInt(b.dataset.idx), -1)) { await saveGlobalProjectsToServer(); renderAll(); }
      }));
      container.querySelectorAll('.pgrp-dn').forEach(b => b.addEventListener('click', async e => {
        e.stopPropagation();
        if (moveArrItem(projectGroups, parseInt(b.dataset.idx), 1)) { await saveGlobalProjectsToServer(); renderAll(); }
      }));
      container.querySelectorAll('.pgrp-edit').forEach(b => b.addEventListener('click', e => {
        e.stopPropagation();
        openGroupEditorModal(b.dataset.id);
      }));
      container.querySelectorAll('.pgrp-del').forEach(b => b.addEventListener('click', async e => {
        e.stopPropagation();
        const grp = projectGroups.find(g => g.id === b.dataset.id);
        if (!grp) return;
        if (!confirm('确认删除分组“' + grp.name + '”？（仅删除分组绑定，不会删除组内项目）')) return;
        projectGroups = projectGroups.filter(g => g.id !== b.dataset.id);
        await saveGlobalProjectsToServer();
        renderAll();
      }));
    }

    // ==================== 新建/编辑项目分组弹窗 ====================
    function openGroupEditorModal(groupId = null) {
      editingGroupId = groupId;
      const grp = groupId ? projectGroups.find(g => g.id === groupId) : null;
      document.getElementById('groupEditorTitle').textContent = grp ? ('编辑项目分组: ' + grp.name) : '📦 新建项目分组';
      document.getElementById('grpNameInput').value = grp ? (grp.name || '') : '';

      const selW = grp ? (grp.workerIds || []) : [];
      const selP = grp ? (grp.pageIds || []) : [];

      const wBox = document.getElementById('grpWorkerSelectBox');
      if (!workerProjects.length) {
        wBox.innerHTML = '<div style="color:#94a3b8; font-size:12px;">暂无 Worker 项目</div>';
      } else {
        wBox.innerHTML = '<div class="attach-grid">' + workerProjects.map(w =>
          '<label class="attach-item"><input type="checkbox" class="grp-ed-w-cb" value="' + escapeHtml(w.id) + '" ' + (selW.includes(w.id) ? 'checked' : '') + '> ' + escapeHtml(w.name) + '</label>'
        ).join('') + '</div>';
      }

      const pBox = document.getElementById('grpPageSelectBox');
      if (!pageProjects.length) {
        pBox.innerHTML = '<div style="color:#94a3b8; font-size:12px;">暂无 Pages 项目</div>';
      } else {
        pBox.innerHTML = '<div class="attach-grid">' + pageProjects.map(p =>
          '<label class="attach-item"><input type="checkbox" class="grp-ed-p-cb" value="' + escapeHtml(p.id) + '" ' + (selP.includes(p.id) ? 'checked' : '') + '> ' + escapeHtml(p.name) + '</label>'
        ).join('') + '</div>';
      }

      // 绑定服务器卡片：上下分区默认缩起，原已绑定该分组项目的服务器自动勾选
      const initiallyBoundServers = new Set();
      if (grp) {
        accounts.forEach(acc => {
          const aw = acc.attachedWorkers || [];
          const ap = acc.attachedPages || [];
          const hasW = selW.some(id => aw.includes(id));
          const hasP = selP.some(id => ap.includes(id));
          if (hasW || hasP) initiallyBoundServers.add(acc.identifier);
        });
      }
      resetServerHalvesCollapsed('grpShownSrvBody', 'grpHiddenSrvBody');
      renderServerBindHalves('grpShownSrvBody', 'grpHiddenSrvBody', 'grpShownSrvCount', 'grpHiddenSrvCount', 'grp-ed-srv-cb', initiallyBoundServers);

      document.getElementById('groupEditorModal').classList.add('active');
    }

    document.getElementById('btnAddProjectGroup').addEventListener('click', e => {
      e.stopPropagation();
      openGroupEditorModal(null);
    });
    document.getElementById('btnCancelGroupEditor').addEventListener('click', () => {
      document.getElementById('groupEditorModal').classList.remove('active');
    });

    document.getElementById('btnSaveGroupEditor').addEventListener('click', async () => {
      const name = document.getElementById('grpNameInput').value.trim();
      if (!name) return alert('请填写分组名称');
      const workerIds = Array.from(document.querySelectorAll('.grp-ed-w-cb:checked')).map(cb => cb.value);
      const pageIds = Array.from(document.querySelectorAll('.grp-ed-p-cb:checked')).map(cb => cb.value);
      const checkedSrvSet = new Set(Array.from(document.querySelectorAll('.grp-ed-srv-cb:checked')).map(cb => cb.value));

      const prevGrp = editingGroupId ? projectGroups.find(g => g.id === editingGroupId) : null;
      const prevW = prevGrp ? (prevGrp.workerIds || []) : [];
      const prevP = prevGrp ? (prevGrp.pageIds || []) : [];
      const allGroupW = Array.from(new Set([...prevW, ...workerIds]));
      const allGroupP = Array.from(new Set([...prevP, ...pageIds]));

      let finalGroupId = editingGroupId;
      if (editingGroupId) {
        const idx = projectGroups.findIndex(g => g.id === editingGroupId);
        if (idx >= 0) projectGroups[idx] = { ...projectGroups[idx], name, workerIds, pageIds };
      } else {
        finalGroupId = 'grp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        projectGroups.push({ id: finalGroupId, name, workerIds, pageIds });
        collapseState.pgrpExpanded[finalGroupId] = true;
      }

      // 将该分组绑定至已勾选的服务器，不绑定至未勾选的服务器
      const changedIdentifiers = [];
      accounts.forEach(acc => {
        const isChecked = checkedSrvSet.has(acc.identifier);
        const curW = Array.isArray(acc.attachedWorkers) ? [...acc.attachedWorkers] : [];
        const curP = Array.isArray(acc.attachedPages) ? [...acc.attachedPages] : [];
        const nextW = isChecked
          ? Array.from(new Set([...curW, ...workerIds]))
          : curW.filter(id => !allGroupW.includes(id));
        const nextP = isChecked
          ? Array.from(new Set([...curP, ...pageIds]))
          : curP.filter(id => !allGroupP.includes(id));
        const wChanged = nextW.length !== curW.length || nextW.some((v, i) => v !== curW[i]);
        const pChanged = nextP.length !== curP.length || nextP.some((v, i) => v !== curP[i]);
        if (wChanged || pChanged) {
          acc.attachedWorkers = nextW;
          acc.attachedPages = nextP;
          changedIdentifiers.push(acc.identifier);
        }
      });

      const res = await saveGlobalProjectsToServer();
      if (changedIdentifiers.length > 0) {
        await persistAccountsBatch(changedIdentifiers);
      }
      if (res.success) {
        document.getElementById('groupEditorModal').classList.remove('active');
        setZoneExpanded('zoneGroupBody', true);
        renderAll();
      } else {
        alert('保存分组失败');
      }
    });

    function updateRecordSettingBadge(maxLimit, pageSizeVal) {
      const badge = document.getElementById('recordSettingBadge');
      if (!badge) return;
      const limitStr = Number(maxLimit) === 0 ? '不限制' : ('上限 ' + maxLimit + ' 条');
      const pageStr = pageSizeVal === 'all' ? '全部/页' : (pageSizeVal + '条/页');
      badge.textContent = limitStr + ' · ' + pageStr;
    }

    document.getElementById('btnSaveRecordSettings').addEventListener('click', async function () {
      const maxInput = document.getElementById('maxDeployRecordsInput');
      const pageSel = document.getElementById('defaultRecordPageSizeSelect');
      const maxVal = Math.max(0, parseInt(maxInput.value, 10) || 0);
      maxInput.value = maxVal;
      const pageVal = pageSel.value;

      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          defaultPrefix: sysDefaultPrefix,
          prefixes: prefixList,
          maxDeployRecords: maxVal,
          defaultRecordPageSize: pageVal === 'all' ? 'all' : parseInt(pageVal, 10)
        })
      });
      const data = await res.json();
      if (data.success) {
        updateRecordSettingBadge(data.maxDeployRecords, String(data.defaultRecordPageSize));
        alert('✅ 部署记录设置已保存！');
      } else {
        alert('❌ 保存失败: ' + (data.error || '未知错误'));
      }
    });

    /* 缺省前缀下拉切换与设置弹窗逻辑 */
    document.getElementById('sysDefaultPrefixSelect').addEventListener('change', async function () {
      const selectedVal = ensureTrailingSlash(this.value);
      sysDefaultPrefix = selectedVal;
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultPrefix: selectedVal, prefixes: prefixList })
      });
      const data = await res.json();
      if (!data.success) alert('切换前缀失败');
    });

    function renderPrefixManageList() {
      const box = document.getElementById('prefixManageList');
      box.innerHTML = '';
      if (!draftPrefixes.length) {
        box.innerHTML = '<div style="text-align:center; color:#94a3b8; font-size:12px; padding:12px;">暂无前缀，请在上方输入后点击“添加”。</div>';
        return;
      }
      draftPrefixes.forEach((p, idx) => {
        const row = document.createElement('div');
        row.className = 'prefix-manage-row';
        const disUp = idx === 0 ? 'disabled' : '';
        const disDn = idx === draftPrefixes.length - 1 ? 'disabled' : '';
        row.innerHTML =
          '<input type="text" class="draft-prefix-input" data-idx="' + idx + '" value="' + escapeHtml(p) + '">' +
          '<button type="button" class="btn-icon pm-up" ' + disUp + ' data-idx="' + idx + '" title="上移">' + ICONS.up + '</button>' +
          '<button type="button" class="btn-icon pm-dn" ' + disDn + ' data-idx="' + idx + '" title="下移">' + ICONS.down + '</button>' +
          '<button type="button" class="btn-icon pm-del" data-idx="' + idx + '" style="color:#ef4444" title="删除">' + ICONS.del + '</button>';
        box.appendChild(row);
      });

      box.querySelectorAll('.draft-prefix-input').forEach(inp => {
        inp.addEventListener('change', function () {
          const i = parseInt(this.dataset.idx);
          const norm = ensureTrailingSlash(this.value);
          this.value = norm;
          draftPrefixes[i] = norm;
        });
      });
      box.querySelectorAll('.pm-up').forEach(btn => {
        btn.addEventListener('click', () => {
          syncDraftInputsFromDom();
          if (moveArrItem(draftPrefixes, parseInt(btn.dataset.idx), -1)) renderPrefixManageList();
        });
      });
      box.querySelectorAll('.pm-dn').forEach(btn => {
        btn.addEventListener('click', () => {
          syncDraftInputsFromDom();
          if (moveArrItem(draftPrefixes, parseInt(btn.dataset.idx), 1)) renderPrefixManageList();
        });
      });
      box.querySelectorAll('.pm-del').forEach(btn => {
        btn.addEventListener('click', () => {
          syncDraftInputsFromDom();
          draftPrefixes.splice(parseInt(btn.dataset.idx), 1);
          renderPrefixManageList();
        });
      });
    }

    function syncDraftInputsFromDom() {
      const inputs = document.querySelectorAll('#prefixManageList .draft-prefix-input');
      if (inputs.length === draftPrefixes.length) {
        draftPrefixes = Array.from(inputs).map(el => ensureTrailingSlash(el.value)).filter(Boolean);
      }
    }

    document.getElementById('btnOpenPrefixModal').addEventListener('click', function (e) {
      e.stopPropagation();
      draftPrefixes = [...prefixList];
      document.getElementById('newPrefixInput').value = '';
      renderPrefixManageList();
      document.getElementById('prefixModal').classList.add('active');
    });

    document.getElementById('btnAddPrefixItem').addEventListener('click', function () {
      syncDraftInputsFromDom();
      const raw = document.getElementById('newPrefixInput').value.trim();
      if (!raw) return alert('请输入前缀地址');
      const norm = ensureTrailingSlash(raw);
      if (!draftPrefixes.includes(norm)) {
        draftPrefixes.push(norm);
      }
      document.getElementById('newPrefixInput').value = '';
      renderPrefixManageList();
    });

    document.getElementById('newPrefixInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        document.getElementById('btnAddPrefixItem').click();
      }
    });

    document.getElementById('btnCancelPrefixModal').addEventListener('click', () => {
      document.getElementById('prefixModal').classList.remove('active');
    });

    document.getElementById('btnSavePrefixModal').addEventListener('click', async function () {
      syncDraftInputsFromDom();
      const cleaned = draftPrefixes.map(ensureTrailingSlash).filter(Boolean);
      const nextDefault = cleaned.includes(sysDefaultPrefix) ? sysDefaultPrefix : (cleaned[0] || '');
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: cleaned, defaultPrefix: nextDefault })
      });
      const data = await res.json();
      if (data.success) {
        prefixList = data.prefixes || cleaned;
        sysDefaultPrefix = data.defaultPrefix ?? nextDefault;
        renderPrefixDropdown();
        document.getElementById('prefixModal').classList.remove('active');
      } else {
        alert('保存失败');
      }
    });

    /* 备份恢复逻辑 */
    document.getElementById('btnBackup').addEventListener('click', async () => {
      if (!confirm('备份当前所有配置到 KV？')) return;
      const data = await (await fetch('/api/accounts/backup', { method: 'POST' })).json();
      alert(data.success ? '✅ 成功！文件名: ' + data.key : '❌ 失败');
    });
    document.getElementById('btnExport').addEventListener('click', () => window.location.href = '/api/accounts/export');
    document.getElementById('btnShowRestore').addEventListener('click', async () => {
      const data = await (await fetch('/api/accounts/backup')).json();
      if (!data.success || !data.backups.length) return alert('未找到备份');
      const sel = document.getElementById('backupSelect'); sel.innerHTML = '';
      data.backups.sort().reverse().forEach(b => sel.appendChild(new Option(b, b)));
      document.getElementById('restoreModal').classList.add('active');
    });
    document.getElementById('btnConfirmRestore').addEventListener('click', async () => {
      const key = document.getElementById('backupSelect').value; if (!key || !confirm('将覆盖所有配置！确认？')) return;
      const data = await (await fetch('/api/accounts/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) })).json();
      if (data.success) { alert('✅ 恢复成功'); document.getElementById('restoreModal').classList.remove('active'); loadAccounts(); }
    });
    document.getElementById('btnCancelRestore').addEventListener('click', () => document.getElementById('restoreModal').classList.remove('active'));
    document.getElementById('btnImport').addEventListener('click', () => document.getElementById('importFile').click());
    document.getElementById('importFile').addEventListener('change', function (e) {
      const file = e.target.files[0]; if (!file) return;
      const reader = new FileReader();
      reader.onload = async e => {
        try {
          const json = JSON.parse(e.target.result);
          if (!confirm('将导入并覆盖配置！确认？')) return;
          const data = await (await fetch('/api/accounts/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) })).json();
          if (data.success) { alert('✅ 导入成功'); loadAccounts(); } else alert('❌ 失败');
        } catch (err) { alert('⚠️ JSON 解析失败'); }
        document.getElementById('importFile').value = '';
      }; reader.readAsText(file);
    });

    // ==================== API Token 区 & 绑定的域名区 & 组项目域名选择器 ====================
    function syncDraftTokensFromDom() {
      const rows = document.querySelectorAll('#apiTokenList .tok-row-item');
      if (rows.length !== draftTokens.length) return;
      rows.forEach((row, idx) => {
        draftTokens[idx].name = row.querySelector('.tok-name-inp').value.trim();
        draftTokens[idx].value = row.querySelector('.tok-val-inp').value.trim();
        draftTokens[idx].active = row.querySelector('.tok-radio').checked;
      });
      if (draftTokens.length > 0 && !draftTokens.some(t => t.active)) {
        draftTokens[0].active = true;
      }
    }

    function updateActiveTokenLabel() {
      const lbl = document.getElementById('activeTokenNameLabel');
      if (!lbl) return;
      const act = draftTokens.find(t => t.active) || draftTokens[0];
      lbl.textContent = '当前使用: ' + (act && act.name ? act.name : (act && act.value ? '未命名 Token' : '未设置'));
    }

    function renderApiTokenList() {
      const box = document.getElementById('apiTokenList');
      box.innerHTML = '';
      updateActiveTokenLabel();
      if (!draftTokens.length) {
        box.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:6px 0;">暂无 API Token，请点击右上角“添加 Token”。</div>';
        return;
      }
      draftTokens.forEach((tok, idx) => {
        const row = document.createElement('div');
        row.className = 'list-item-card tok-row-item';
        const disUp = idx === 0 ? 'disabled' : '';
        const disDn = idx === draftTokens.length - 1 ? 'disabled' : '';
        row.innerHTML =
          '<label style="display:flex; align-items:center; gap:3px; margin:0; font-size:12px; color:#1e293b; cursor:pointer; flex-shrink:0;" title="单选为使用">' +
            '<input type="radio" name="activeTokenRadio" class="tok-radio" ' + (tok.active ? 'checked' : '') + '> 使用' +
          '</label>' +
          '<input type="text" class="tok-name-inp" placeholder="Token 名称" value="' + escapeHtml(tok.name || '') + '" style="flex:1.2; min-width:105px; padding:6px 8px; font-size:12px; background:#fff;">' +
          '<div class="pwd-wrap" style="flex:2; min-width:140px;">' +
            '<input type="password" class="tok-val-inp" placeholder="Token 值" value="' + escapeHtml(tok.value || '') + '" style="padding:6px 32px 6px 8px !important; font-size:12px; background:#fff;">' +
            '<div class="pwd-toggle" onclick="togglePwd(this)">' + EYE_CLOSED + '</div>' +
          '</div>' +
          '<button type="button" class="btn-icon tok-up" ' + disUp + ' title="上移">' + ICONS.up + '</button>' +
          '<button type="button" class="btn-icon tok-dn" ' + disDn + ' title="下移">' + ICONS.down + '</button>' +
          '<button type="button" class="btn-icon tok-del" style="color:#ef4444" title="删除">' + ICONS.del + '</button>';

        row.querySelector('.tok-radio').addEventListener('change', () => {
          syncDraftTokensFromDom();
          updateActiveTokenLabel();
        });
        row.querySelector('.tok-name-inp').addEventListener('input', () => {
          syncDraftTokensFromDom();
          updateActiveTokenLabel();
        });
        row.querySelector('.tok-up').addEventListener('click', () => {
          syncDraftTokensFromDom();
          if (moveArrItem(draftTokens, idx, -1)) renderApiTokenList();
        });
        row.querySelector('.tok-dn').addEventListener('click', () => {
          syncDraftTokensFromDom();
          if (moveArrItem(draftTokens, idx, 1)) renderApiTokenList();
        });
        row.querySelector('.tok-del').addEventListener('click', () => {
          syncDraftTokensFromDom();
          draftTokens.splice(idx, 1);
          if (draftTokens.length > 0 && !draftTokens.some(t => t.active)) draftTokens[0].active = true;
          renderApiTokenList();
        });
        box.appendChild(row);
      });
    }

    document.getElementById('btnAddApiToken').addEventListener('click', (e) => {
      e.preventDefault();
      syncDraftTokensFromDom();
      const makeActive = draftTokens.length === 0;
      draftTokens.push({ id: 'tok_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5), name: 'Token ' + (draftTokens.length + 1), value: '', active: makeActive });
      renderApiTokenList();
    });

    function syncDraftBoundDomainsFromDom() {
      const rows = document.querySelectorAll('#boundDomainList .dom-row-item');
      if (rows.length !== draftBoundDomains.length) return;
      rows.forEach((row, idx) => {
        draftBoundDomains[idx].domain = row.querySelector('.dom-val-inp').value.trim().replace(/^https?:\\/\\//i, '').replace(/\\/$/, '').toLowerCase();
        draftBoundDomains[idx].show = row.querySelector('.dom-show-cb').checked;
      });
      const shownSet = new Set(draftBoundDomains.filter(d => d.show && d.domain).map(d => d.domain));
      draftSelectedDomains = draftSelectedDomains.filter(d => shownSet.has(d));
    }

    function renderGroupDomainSelector() {
      const box = document.getElementById('groupDomainSelectorBox');
      const shownDomains = draftBoundDomains.filter(d => d.show && d.domain);
      if (shownDomains.length === 0) {
        box.innerHTML = '<div style="color:#94a3b8; font-size:12px;">暂无设置为“显示”的绑定域名。请先在“账户信息 -> 绑定的域名区”中添加并勾选“显示”。</div>';
        return;
      }
      box.innerHTML = '<div class="attach-grid">' + shownDomains.map(d => {
        const isUsed = draftSelectedDomains.includes(d.domain);
        return '<label class="attach-item" style="justify-content:space-between;">' +
          '<span style="display:flex; align-items:center; min-width:0;">' +
            '<input type="checkbox" class="grp-use-dom-cb" value="' + escapeHtml(d.domain) + '" ' + (isUsed ? 'checked' : '') + '>' +
            '<span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + escapeHtml(d.domain) + '</span>' +
          '</span>' +
          '<span class="tag-pill ' + (isUsed ? 'domain' : '') + '" style="margin:0; font-size:10px;">' + (isUsed ? '使用' : '备用') + '</span>' +
        '</label>';
      }).join('') + '</div>';

      box.querySelectorAll('.grp-use-dom-cb').forEach(cb => {
        cb.addEventListener('change', function () {
          const val = this.value;
          if (this.checked) {
            if (!draftSelectedDomains.includes(val)) draftSelectedDomains.push(val);
          } else {
            draftSelectedDomains = draftSelectedDomains.filter(x => x !== val);
          }
          renderGroupDomainSelector();
        });
      });
    }

    function renderBoundDomainList() {
      const box = document.getElementById('boundDomainList');
      box.innerHTML = '';
      if (!draftBoundDomains.length) {
        box.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:6px 0;">暂无绑定域名，请点击右上角“添加域名”。</div>';
        renderGroupDomainSelector();
        return;
      }
      draftBoundDomains.forEach((domObj, idx) => {
        const row = document.createElement('div');
        row.className = 'list-item-card dom-row-item';
        const disUp = idx === 0 ? 'disabled' : '';
        const disDn = idx === draftBoundDomains.length - 1 ? 'disabled' : '';
        row.innerHTML =
          '<label style="display:flex; align-items:center; gap:3px; margin:0; font-size:12px; color:#1e293b; cursor:pointer; flex-shrink:0;" title="勾选后在组项目域名中可选">' +
            '<input type="checkbox" class="dom-show-cb" ' + (domObj.show ? 'checked' : '') + '> 显示' +
          '</label>' +
          '<input type="text" class="dom-val-inp" placeholder="例如：example.com" value="' + escapeHtml(domObj.domain || '') + '" style="flex:2; min-width:140px; padding:6px 8px; font-size:12px; background:#fff;">' +
          '<button type="button" class="btn-icon dom-up" ' + disUp + ' title="上移">' + ICONS.up + '</button>' +
          '<button type="button" class="btn-icon dom-dn" ' + disDn + ' title="下移">' + ICONS.down + '</button>' +
          '<button type="button" class="btn-icon dom-del" style="color:#ef4444" title="删除">' + ICONS.del + '</button>';

        row.querySelector('.dom-show-cb').addEventListener('change', () => {
          syncDraftBoundDomainsFromDom();
          renderGroupDomainSelector();
        });
        row.querySelector('.dom-val-inp').addEventListener('change', () => {
          syncDraftBoundDomainsFromDom();
          renderGroupDomainSelector();
        });
        row.querySelector('.dom-up').addEventListener('click', () => {
          syncDraftBoundDomainsFromDom();
          if (moveArrItem(draftBoundDomains, idx, -1)) renderBoundDomainList();
        });
        row.querySelector('.dom-dn').addEventListener('click', () => {
          syncDraftBoundDomainsFromDom();
          if (moveArrItem(draftBoundDomains, idx, 1)) renderBoundDomainList();
        });
        row.querySelector('.dom-del').addEventListener('click', () => {
          syncDraftBoundDomainsFromDom();
          draftBoundDomains.splice(idx, 1);
          renderBoundDomainList();
        });
        box.appendChild(row);
      });
      renderGroupDomainSelector();
    }

    document.getElementById('btnAddBoundDomain').addEventListener('click', (e) => {
      e.preventDefault();
      syncDraftBoundDomainsFromDom();
      draftBoundDomains.push({ id: 'dom_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5), domain: '', show: false });
      renderBoundDomainList();
    });

    function buildProjKvRow(binding = '', name = '', action = 'keep') {
      const div = document.createElement('div');
      div.className = 'kv-row-item';
      div.style.cssText = 'display:flex; gap:6px; align-items:center;';
      div.innerHTML = \`
        <input type="text" class="k-bind" placeholder="KV变量(如KV)" value="\${escapeHtml(binding)}" style="flex:2; padding:6px; font-size:12px;">
        <input type="text" class="k-repo" placeholder="KV仓库名" value="\${escapeHtml(name)}" style="flex:3; padding:6px; font-size:12px;">
        <select class="k-act" style="flex:1; padding:6px; font-size:12px;">
          <option value="keep" \${action === 'keep' ? 'selected' : ''}>保留</option>
          <option value="clear" \${action === 'clear' ? 'selected' : ''}>清空</option>
        </select>
        <span class="r-kv" style="color:#ef4444; cursor:pointer; font-size:14px; padding:4px;" title="删除">✖</span>
      \`;
      div.querySelector('.r-kv').addEventListener('click', () => div.remove());
      document.getElementById('projKvList').appendChild(div);
    }
    document.getElementById('btnAddProjKv').addEventListener('click', (e) => {
      e.preventDefault();
      buildProjKvRow();
    });

    function buildEnvRow(containerId, name = '', value = '', action = 'keep') {
      const div = document.createElement('div');
      div.className = 'env-row-item';
      div.style.cssText = 'display:flex; gap:6px; align-items:center;';
      div.innerHTML = \`
        <input type="text" class="e-name" placeholder="变量名" value="\${escapeHtml(name)}" style="flex:2; padding:6px; font-size:12px;">
        <input type="text" class="e-val" placeholder="变量值" value="\${escapeHtml(value)}" style="flex:3; padding:6px; font-size:12px;">
        <select class="e-act" style="flex:1; padding:6px; font-size:12px;">
          <option value="keep" \${action === 'keep' ? 'selected' : ''}>保留</option>
          <option value="replace" \${action === 'replace' ? 'selected' : ''}>替换</option>
        </select>
        <span class="r-env" style="color:#ef4444; cursor:pointer; font-size:14px; padding:4px;" title="删除">✖</span>
      \`;
      div.querySelector('.r-env').addEventListener('click', () => div.remove());
      document.getElementById(containerId).appendChild(div);
    }
    document.getElementById('btnAddAccEnv').addEventListener('click', (e) => { e.preventDefault(); buildEnvRow('accEnvList'); });
    document.getElementById('btnAddProjEnv').addEventListener('click', (e) => { e.preventDefault(); buildEnvRow('projEnvList'); });

    function syncAttachGroupCheckboxes() {
      document.querySelectorAll('#attachGroupBox .att-grp-block').forEach(block => {
        const grpCb = block.querySelector('.att-grp-cb');
        const itemCbs = Array.from(block.querySelectorAll('.att-grp-item-cb'));
        if (grpCb && itemCbs.length > 0) {
          grpCb.checked = itemCbs.every(c => c.checked);
        }
      });
    }

    function renderAttachGroupBox(selectedWorkers = [], selectedPages = []) {
      const box = document.getElementById('attachGroupBox');
      box.innerHTML = '';
      const validGroups = (projectGroups || []).filter(g => {
        const w = (g.workerIds || []).map(id => workerProjects.find(x => x.id === id)).filter(Boolean);
        const p = (g.pageIds || []).map(id => pageProjects.find(x => x.id === id)).filter(Boolean);
        return w.length > 0 || p.length > 0;
      });
      if (validGroups.length === 0) {
        box.innerHTML = '<div style="color:#94a3b8; font-size:12px;">暂无已绑定项目的分组</div>';
        return;
      }

      validGroups.forEach(g => {
        const wList = (g.workerIds || []).map(id => workerProjects.find(x => x.id === id)).filter(Boolean);
        const pList = (g.pageIds || []).map(id => pageProjects.find(x => x.id === id)).filter(Boolean);

        const block = document.createElement('div');
        block.className = 'att-grp-block';

        let itemsHtml = '<div class="attach-grid">';
        wList.forEach(w => {
          const chk = selectedWorkers.includes(w.id) ? 'checked' : '';
          itemsHtml += '<label class="attach-item"><input type="checkbox" class="att-grp-item-cb" data-type="worker" value="' + escapeHtml(w.id) + '" ' + chk + '> 🚀 ' + escapeHtml(w.name) + '</label>';
        });
        pList.forEach(p => {
          const chk = selectedPages.includes(p.id) ? 'checked' : '';
          itemsHtml += '<label class="attach-item"><input type="checkbox" class="att-grp-item-cb" data-type="page" value="' + escapeHtml(p.id) + '" ' + chk + '> 📄 ' + escapeHtml(p.name) + '</label>';
        });
        itemsHtml += '</div>';

        block.innerHTML =
          '<div class="att-grp-header">' +
            '<span style="display:flex; align-items:center; gap:4px;"><input type="checkbox" class="att-grp-cb" data-grp-id="' + escapeHtml(g.id) + '"> 📦 ' + escapeHtml(g.name) + ' (' + (wList.length + pList.length) + ')</span>' +
            '<span class="att-grp-arrow" style="color:#94a3b8; font-size:11px;">▼</span>' +
          '</div>' +
          '<div class="att-grp-body">' + itemsHtml + '</div>';

        box.appendChild(block);
      });

      box.querySelectorAll('.att-grp-header').forEach(h => {
        h.addEventListener('click', function (e) {
          if (e.target.tagName === 'INPUT') return;
          const body = this.nextElementSibling;
          const next = !body.classList.contains('active');
          body.classList.toggle('active', next);
          this.querySelector('.att-grp-arrow').textContent = next ? '▲' : '▼';
        });
      });

      box.querySelectorAll('.att-grp-cb').forEach(cb => {
        cb.addEventListener('change', function (e) {
          e.stopPropagation();
          const block = this.closest('.att-grp-block');
          const body = block.querySelector('.att-grp-body');
          if (this.checked && body) {
            body.classList.add('active');
            block.querySelector('.att-grp-arrow').textContent = '▲';
          }
          block.querySelectorAll('.att-grp-item-cb').forEach(icb => {
            icb.checked = this.checked;
            const targetBox = icb.dataset.type === 'worker' ? document.getElementById('attachWorkerBox') : document.getElementById('attachPageBox');
            const mirror = targetBox.querySelector('input[type="checkbox"][value="' + icb.value + '"]');
            if (mirror) mirror.checked = this.checked;
          });
        });
      });

      box.querySelectorAll('.att-grp-item-cb').forEach(icb => {
        icb.addEventListener('change', function () {
          const targetBox = this.dataset.type === 'worker' ? document.getElementById('attachWorkerBox') : document.getElementById('attachPageBox');
          const mirror = targetBox.querySelector('input[type="checkbox"][value="' + this.value + '"]');
          if (mirror) mirror.checked = this.checked;
          syncAttachGroupCheckboxes();
        });
      });
    }

    function renderSingleAttachBox(boxId, list, selectedIds, cbClass, emptyText) {
      const box = document.getElementById(boxId);
      box.innerHTML = '';
      if (!list || list.length === 0) {
        box.innerHTML = '<div style="color:#94a3b8; font-size:12px;">' + emptyText + '</div>';
        return;
      }

      const visibleList = list.filter(item => item.show !== false);
      const hiddenList = list.filter(item => item.show === false);

      if (visibleList.length > 0) {
        const grid = document.createElement('div');
        grid.className = 'attach-grid';
        grid.innerHTML = visibleList.map(item => {
          const checked = selectedIds.includes(item.id) ? 'checked' : '';
          return '<label class="attach-item"><input type="checkbox" class="' + cbClass + '" value="' + escapeHtml(item.id) + '" ' + checked + '> ' + escapeHtml(item.name) + '</label>';
        }).join('');
        box.appendChild(grid);
      } else {
        const tip = document.createElement('div');
        tip.style.cssText = 'color:#94a3b8; font-size:12px; margin-bottom:4px;';
        tip.textContent = '暂无启用显示的项目';
        box.appendChild(tip);
      }

      if (hiddenList.length > 0) {
        const wrap = document.createElement('div');
        wrap.className = 'hidden-proj-wrapper';
        wrap.style.marginTop = visibleList.length > 0 ? '8px' : '0';

        const header = document.createElement('div');
        header.className = 'hidden-proj-header';
        header.innerHTML = '<span>🙈 隐藏的项目 (' + hiddenList.length + ')</span><span class="h-arrow">▼</span>';

        const body = document.createElement('div');
        body.className = 'hidden-proj-body';
        const hGrid = document.createElement('div');
        hGrid.className = 'attach-grid';
        hGrid.innerHTML = hiddenList.map(item => {
          const checked = selectedIds.includes(item.id) ? 'checked' : '';
          return '<label class="attach-item"><input type="checkbox" class="' + cbClass + '" value="' + escapeHtml(item.id) + '" ' + checked + '> <span style="color:#94a3b8;">' + escapeHtml(item.name) + '</span></label>';
        }).join('');
        body.appendChild(hGrid);

        header.addEventListener('click', () => {
          const next = !body.classList.contains('active');
          body.classList.toggle('active', next);
          header.querySelector('.h-arrow').textContent = next ? '▲' : '▼';
        });

        wrap.appendChild(header);
        wrap.appendChild(body);
        box.appendChild(wrap);
      }

      box.querySelectorAll('.' + cbClass).forEach(cb => {
        cb.addEventListener('change', function () {
          const grpType = cbClass === 'att-w-cb' ? 'worker' : 'page';
          const mirror = document.querySelector('#attachGroupBox .att-grp-item-cb[data-type="' + grpType + '"][value="' + this.value + '"]');
          if (mirror) mirror.checked = this.checked;
          syncAttachGroupCheckboxes();
        });
      });
    }

    function renderAttachGrids(selectedWorkers = [], selectedPages = []) {
      renderSingleAttachBox('attachWorkerBox', workerProjects, selectedWorkers, 'att-w-cb', '请先在 Worker 项目区添加项目');
      renderSingleAttachBox('attachPageBox', pageProjects, selectedPages, 'att-p-cb', '请先在 Pages 项目区添加项目');
      renderAttachGroupBox(selectedWorkers, selectedPages);
      syncAttachGroupCheckboxes();
    }

    /* 第一区：服务器组新增/编辑弹窗 */
    function openAddAccount() {
      editingIdentifier = null;
      resetModalCollapsesToDefaultCollapsed();
      document.getElementById('modalTitle').textContent = '添加服务器组';
      document.getElementById('editIdentifier').value = '';
      document.getElementById('editDescription').value = '';
      document.getElementById('editCfAccount').value = '';
      document.getElementById('editCfPassword').value = '';
      document.getElementById('editEmailPassword').value = '';
      document.getElementById('editAccountId').value = '';
      document.getElementById('editApiKey').value = '';
      draftTokens = [];
      draftBoundDomains = [];
      draftSelectedDomains = [];
      renderApiTokenList();
      renderBoundDomainList();
      document.getElementById('editCfDomain').checked = false;
      document.getElementById('accEnvList').innerHTML = '';
      document.getElementById('editAccountShow').checked = true;
      document.getElementById('editShowCfUsage').checked = false;
      syncShowCfUsageVisibility();
      renderAttachGrids([], []);
      document.getElementById('editModal').classList.add('active');
    }

    function syncShowCfUsageVisibility() {
      const accShown = document.getElementById('editAccountShow').checked;
      const wrap = document.getElementById('editShowCfUsageWrap');
      const cb = document.getElementById('editShowCfUsage');
      if (accShown) {
        wrap.style.display = 'flex';
      } else {
        wrap.style.display = 'none';
        cb.checked = false;
      }
    }
    document.getElementById('editAccountShow').addEventListener('change', syncShowCfUsageVisibility);

    function openEditAccount(id) {
      const acc = accounts.find(a => a.identifier === id); if (!acc) return;
      editingIdentifier = id;
      resetModalCollapsesToDefaultCollapsed();
      document.getElementById('modalTitle').textContent = '编辑服务器组: ' + id;
      document.getElementById('editIdentifier').value = acc.identifier || '';
      document.getElementById('editDescription').value = acc.description || '';
      document.getElementById('editCfAccount').value = acc.cfAccount || '';
      document.getElementById('editCfPassword').value = acc.cfPassword || '';
      document.getElementById('editEmailPassword').value = acc.emailPassword || '';
      document.getElementById('editAccountId').value = acc.accountId || '';
      document.getElementById('editApiKey').value = acc.apiKey || '';

      if (Array.isArray(acc.apiTokens) && acc.apiTokens.length > 0) {
        draftTokens = acc.apiTokens.map((t, idx) => ({
          id: t.id || ('tok_' + idx),
          name: t.name || ('Token ' + (idx + 1)),
          value: t.value || '',
          active: t.active === true
        }));
        if (!draftTokens.some(t => t.active)) draftTokens[0].active = true;
      } else if (acc.token) {
        draftTokens = [{ id: 'tok_0', name: '默认 Token', value: acc.token, active: true }];
      } else {
        draftTokens = [];
      }

      if (Array.isArray(acc.customDomains) && acc.customDomains.length > 0) {
        draftBoundDomains = acc.customDomains.map((d, idx) => ({
          id: d.id || ('dom_' + idx),
          domain: d.domain || '',
          show: d.show === true
        }));
      } else if (acc.domain) {
        draftBoundDomains = String(acc.domain).split(/[,，;；\\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean).map((d, idx) => ({
          id: 'dom_leg_' + idx,
          domain: d,
          show: true
        }));
      } else {
        draftBoundDomains = [];
      }

      const shownSet = new Set(draftBoundDomains.filter(d => d.show && d.domain).map(d => d.domain));
      if (Array.isArray(acc.selectedDomains)) {
        draftSelectedDomains = acc.selectedDomains.map(s => String(s || '').trim().toLowerCase()).filter(d => shownSet.has(d));
      } else {
        draftSelectedDomains = Array.from(shownSet);
      }

      renderApiTokenList();
      renderBoundDomainList();

      document.getElementById('editCfDomain').checked = acc.cfDomain === true;

      document.getElementById('accEnvList').innerHTML = '';
      (acc.envs || []).forEach(e => buildEnvRow('accEnvList', e.name, e.value, e.action));

      document.getElementById('editAccountShow').checked = acc.show !== false;
      document.getElementById('editShowCfUsage').checked = (acc.show !== false) && (acc.showCfUsage === true);
      syncShowCfUsageVisibility();
      renderAttachGrids(acc.attachedWorkers || [], acc.attachedPages || []);
      document.getElementById('editModal').classList.add('active');
    }

    document.getElementById('btnAddAccount').addEventListener('click', (e) => {
      e.stopPropagation();
      openAddAccount();
    });
    document.getElementById('btnCancel').addEventListener('click', () => document.getElementById('editModal').classList.remove('active'));

    document.getElementById('btnSave').addEventListener('click', async () => {
      syncDraftTokensFromDom();
      syncDraftBoundDomainsFromDom();

      const identifier = document.getElementById('editIdentifier').value.trim();
      const description = document.getElementById('editDescription').value.trim();
      const cfAccount = document.getElementById('editCfAccount').value.trim();
      const cfPassword = document.getElementById('editCfPassword').value;
      const emailPassword = document.getElementById('editEmailPassword').value;
      const accountId = document.getElementById('editAccountId').value.trim();
      const apiKey = document.getElementById('editApiKey').value;

      const cleanedTokens = draftTokens.filter(t => t.name || t.value);
      if (cleanedTokens.length > 0 && !cleanedTokens.some(t => t.active)) cleanedTokens[0].active = true;
      const activeTokObj = cleanedTokens.find(t => t.active) || cleanedTokens[0];
      const token = activeTokObj ? activeTokObj.value : '';

      const cleanedDomains = draftBoundDomains.filter(d => d.domain);
      const shownDomSet = new Set(cleanedDomains.filter(d => d.show).map(d => d.domain));
      const selectedDomains = Array.from(new Set(draftSelectedDomains.filter(d => shownDomSet.has(d))));
      const domainSummary = selectedDomains.join(', ');

      const cfDomain = document.getElementById('editCfDomain').checked;
      if (!identifier || !accountId || !token) return alert('服务器标识名称、Account ID 和 API Token 不能为空');

      const getEnvs = (cid) => Array.from(document.querySelectorAll('#' + cid + ' .env-row-item')).map(el => ({
        name: el.querySelector('.e-name').value.trim(),
        value: el.querySelector('.e-val').value.trim(),
        action: el.querySelector('.e-act').value
      })).filter(i => i.name);

      const wSet = new Set(Array.from(document.querySelectorAll('.att-w-cb:checked')).map(cb => cb.value));
      const pSet = new Set(Array.from(document.querySelectorAll('.att-p-cb:checked')).map(cb => cb.value));
      document.querySelectorAll('#attachGroupBox .att-grp-item-cb:checked').forEach(cb => {
        if (cb.dataset.type === 'worker') wSet.add(cb.value);
        else pSet.add(cb.value);
      });

      const accountShown = document.getElementById('editAccountShow').checked;
      const showCfUsage = accountShown && document.getElementById('editShowCfUsage').checked;

      const payload = {
        originalIdentifier: editingIdentifier || '',
        identifier,
        description,
        cfAccount,
        cfPassword,
        emailPassword,
        accountId,
        apiKey,
        apiTokens: cleanedTokens,
        token,
        customDomains: cleanedDomains,
        selectedDomains,
        domain: domainSummary,
        cfDomain,
        showCfUsage,
        show: accountShown,
        envs: getEnvs('accEnvList'),
        attachedWorkers: Array.from(wSet),
        attachedPages: Array.from(pSet)
      };

      const data = await (await fetch('/api/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })).json();
      if (data.success) {
        document.getElementById('editModal').classList.remove('active');
        setZoneExpanded('zone1Body', true);
        loadAccounts();
      } else alert(data.error || '保存失败');
    });

    /* 第二区 & 第三区：全局项目新增/编辑弹窗 */
    function getCurrentBoundGroupIdsForModal() {
      if (Array.isArray(pendingGroupIdsForCurrentProj)) return [...pendingGroupIdsForCurrentProj];
      if (!editingProjId) return [];
      return projectGroups
        .filter(g => (editingProjType === 'worker' ? (g.workerIds || []).includes(editingProjId) : (g.pageIds || []).includes(editingProjId)))
        .map(g => g.id);
    }

    function setProjServerCardOpen(open) {
      const card = document.getElementById('projServerBindCard');
      const arrow = document.getElementById('projSrvArrow');
      if (!card) return;
      card.style.display = open ? 'block' : 'none';
      if (arrow) arrow.textContent = open ? '▲' : '▼';
    }

    function updateProjCronStatusTag() {
      const tag = document.getElementById('pCronStatusTag');
      if (!tag) return;
      const en = document.getElementById('pCronEnabled')?.checked;
      const val = (document.getElementById('pCronValue')?.value || '').trim();
      const unit = document.getElementById('pCronUnit')?.value || 'minute';
      const unitMap = { minute: '分钟', hour: '小时', day: '天', week: '周', month: '月', year: '年' };
      tag.textContent = (en && val) ? ('每 ' + val + ' ' + (unitMap[unit] || unit)) : '未启用';
    }

    document.getElementById('pCronHeader').addEventListener('click', function () {
      const body = document.getElementById('pCronBody');
      const arrow = document.getElementById('pCronArrow');
      if (!body) return;
      const next = !body.classList.contains('active');
      body.classList.toggle('active', next);
      if (arrow) arrow.textContent = next ? '▲' : '▼';
    });
    document.getElementById('pCronEnabled').addEventListener('change', updateProjCronStatusTag);
    document.getElementById('pCronValue').addEventListener('input', updateProjCronStatusTag);
    document.getElementById('pCronUnit').addEventListener('change', updateProjCronStatusTag);

    document.getElementById('btnToggleProjServerCard').addEventListener('click', function () {
      const card = document.getElementById('projServerBindCard');
      const isOpen = card && card.style.display !== 'none';
      setProjServerCardOpen(!isOpen);
    });

    function openProjModal(type, projId = null) {
      editingProjType = type;
      editingProjId = projId;
      pendingGroupIdsForCurrentProj = null;
      const isWorker = type === 'worker';
      document.getElementById('projModalTitle').textContent = (projId ? '编辑 ' : '新增 ') + (isWorker ? 'Worker 项目' : 'Pages 项目');
      document.getElementById('pUrlLabel').textContent = isWorker ? '代码源地址 (JS URL 或相对路径)' : 'ZIP 文件地址 (ZIP URL 或相对路径)';
      document.getElementById('pSubdomainWrap').style.display = 'block';
      document.getElementById('pSubdomainLabel').textContent = '项目子域名设置（可选）';
      const cronWrap = document.getElementById('pCronWrap');
      const cronBody = document.getElementById('pCronBody');
      const cronArrow = document.getElementById('pCronArrow');
      if (cronWrap) cronWrap.style.display = isWorker ? 'block' : 'none';
      if (cronBody) cronBody.classList.remove('active');
      if (cronArrow) cronArrow.textContent = '▼';
      document.getElementById('projKvList').innerHTML = '';
      document.getElementById('projEnvList').innerHTML = '';

      if (projId) {
        const list = isWorker ? workerProjects : pageProjects;
        const proj = list.find(p => p.id === projId);
        if (proj) {
          document.getElementById('pName').value = proj.name || '';
          const kvItems = getProjectKvList(proj);
          if (kvItems.length > 0) {
            kvItems.forEach(k => buildProjKvRow(k.binding, k.name, k.action));
          } else {
            buildProjKvRow();
          }
          document.getElementById('pCodeUrl').value = proj.codeUrl || '';
          document.getElementById('pSubdomain').value = proj.subdomain || '';
          document.getElementById('pShow').checked = proj.show !== false;
          (proj.envs || []).forEach(e => buildEnvRow('projEnvList', e.name, e.value, e.action));
          if (isWorker) {
            const cCfg = (proj.cronTrigger && typeof proj.cronTrigger === 'object') ? proj.cronTrigger : { enabled: false, value: '', unit: 'minute' };
            document.getElementById('pCronEnabled').checked = cCfg.enabled === true;
            document.getElementById('pCronValue').value = cCfg.value || '';
            document.getElementById('pCronUnit').value = cCfg.unit || 'minute';
            updateProjCronStatusTag();
          }
        }
      } else {
        document.getElementById('pName').value = '';
        buildProjKvRow();
        document.getElementById('pCodeUrl').value = '';
        document.getElementById('pSubdomain').value = '';
        document.getElementById('pShow').checked = true;
        if (isWorker) {
          document.getElementById('pCronEnabled').checked = false;
          document.getElementById('pCronValue').value = '';
          document.getElementById('pCronUnit').value = 'minute';
          updateProjCronStatusTag();
        }
      }

      // 渲染项目弹窗内“绑定服务器”卡片（点击“绑定分组”后的“绑定服务器”展开卡片，上下分区默认缩起，原已绑定自动勾选）
      const boundSrvSet = new Set();
      if (projId) {
        accounts.forEach(acc => {
          const arr = isWorker ? (acc.attachedWorkers || []) : (acc.attachedPages || []);
          if (arr.includes(projId)) boundSrvSet.add(acc.identifier);
        });
      }
      setProjServerCardOpen(false);
      resetServerHalvesCollapsed('projShownSrvBody', 'projHiddenSrvBody');
      renderServerBindHalves('projShownSrvBody', 'projHiddenSrvBody', 'projShownSrvCount', 'projHiddenSrvCount', 'proj-ed-srv-cb', boundSrvSet);

      document.getElementById('projModal').classList.add('active');
    }

    document.getElementById('btnAddGlobalWorker').addEventListener('click', (e) => {
      e.stopPropagation();
      openProjModal('worker', null);
    });
    document.getElementById('btnAddGlobalPage').addEventListener('click', (e) => {
      e.stopPropagation();
      openProjModal('page', null);
    });
    document.getElementById('btnCancelProj').addEventListener('click', () => {
      pendingGroupIdsForCurrentProj = null;
      document.getElementById('projModal').classList.remove('active');
    });

    function renderBindGroupChecklist(selectedGroupIds) {
      const box = document.getElementById('bindGroupChecklist');
      if (!projectGroups.length) {
        box.innerHTML = '<div style="color:#94a3b8; font-size:12px;">暂无分组，请在上方输入名称并点击“新建并勾选”。</div>';
        return;
      }
      box.innerHTML = '<div class="attach-grid">' + projectGroups.map(g => {
        const chk = selectedGroupIds.includes(g.id) ? 'checked' : '';
        return '<label class="attach-item"><input type="checkbox" class="bind-grp-cb" value="' + escapeHtml(g.id) + '" ' + chk + '> 📦 ' + escapeHtml(g.name) + '</label>';
      }).join('') + '</div>';
    }

    document.getElementById('btnBindProjectGroup').addEventListener('click', () => {
      const currentSelected = getCurrentBoundGroupIdsForModal();
      document.getElementById('newBindGroupNameInput').value = '';
      renderBindGroupChecklist(currentSelected);
      document.getElementById('bindGroupModal').classList.add('active');
    });

    document.getElementById('btnCreateAndCheckGroup').addEventListener('click', () => {
      const gName = document.getElementById('newBindGroupNameInput').value.trim();
      if (!gName) return alert('请输入新分组名称');
      let existing = projectGroups.find(g => g.name === gName);
      if (!existing) {
        existing = { id: 'grp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5), name: gName, workerIds: [], pageIds: [] };
        projectGroups.push(existing);
      }
      const checkedIds = Array.from(document.querySelectorAll('.bind-grp-cb:checked')).map(cb => cb.value);
      if (!checkedIds.includes(existing.id)) checkedIds.push(existing.id);
      document.getElementById('newBindGroupNameInput').value = '';
      renderBindGroupChecklist(checkedIds);
    });

    document.getElementById('btnCancelBindGroup').addEventListener('click', () => {
      document.getElementById('bindGroupModal').classList.remove('active');
    });

    document.getElementById('btnConfirmBindGroup').addEventListener('click', () => {
      pendingGroupIdsForCurrentProj = Array.from(document.querySelectorAll('.bind-grp-cb:checked')).map(cb => cb.value);
      document.getElementById('bindGroupModal').classList.remove('active');
    });

    document.getElementById('btnSaveProj').addEventListener('click', async () => {
      const name = document.getElementById('pName').value.trim();
      if (!name) return alert('项目名称不能为空');

      const kvs = Array.from(document.querySelectorAll('#projKvList .kv-row-item')).map(el => ({
        binding: el.querySelector('.k-bind').value.trim(),
        name: el.querySelector('.k-repo').value.trim(),
        action: el.querySelector('.k-act').value
      })).filter(i => i.name || i.binding);

      const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };

      const envs = Array.from(document.querySelectorAll('#projEnvList .env-row-item')).map(el => ({
        name: el.querySelector('.e-name').value.trim(),
        value: el.querySelector('.e-val').value.trim(),
        action: el.querySelector('.e-act').value
      })).filter(i => i.name);

      const isWorker = editingProjType === 'worker';
      const finalId = editingProjId || ((isWorker ? 'w_' : 'p_') + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
      const itemObj = {
        id: finalId,
        name,
        kvs,
        kvBinding: firstKv.binding,
        kvName: firstKv.name,
        kvAction: firstKv.action,
        codeUrl: document.getElementById('pCodeUrl').value.trim(),
        subdomain: document.getElementById('pSubdomain').value.trim(),
        envs,
        show: document.getElementById('pShow').checked,
        ...(isWorker ? {
          cronTrigger: {
            enabled: document.getElementById('pCronEnabled').checked,
            value: document.getElementById('pCronValue').value.trim(),
            unit: document.getElementById('pCronUnit').value || 'minute'
          }
        } : {})
      };

      const targetList = isWorker ? workerProjects : pageProjects;
      if (editingProjId) {
        const idx = targetList.findIndex(p => p.id === editingProjId);
        if (idx >= 0) targetList[idx] = itemObj;
      } else {
        targetList.push(itemObj);
      }

      if (Array.isArray(pendingGroupIdsForCurrentProj)) {
        const targetSet = new Set(pendingGroupIdsForCurrentProj);
        projectGroups.forEach(g => {
          const arrKey = isWorker ? 'workerIds' : 'pageIds';
          if (!Array.isArray(g[arrKey])) g[arrKey] = [];
          g[arrKey] = g[arrKey].filter(id => id !== finalId);
          if (targetSet.has(g.id)) {
            g[arrKey].push(finalId);
          }
        });
      }

      // 将该项目绑定至已勾选的服务器，不绑定至未勾选的服务器
      const checkedSrvSet = new Set(Array.from(document.querySelectorAll('.proj-ed-srv-cb:checked')).map(cb => cb.value));
      const changedIdentifiers = [];
      accounts.forEach(acc => {
        const arrKey = isWorker ? 'attachedWorkers' : 'attachedPages';
        const curArr = Array.isArray(acc[arrKey]) ? [...acc[arrKey]] : [];
        const hasId = curArr.includes(finalId);
        const shouldBind = checkedSrvSet.has(acc.identifier);
        let nextArr = curArr;
        if (shouldBind && !hasId) {
          nextArr = [...curArr, finalId];
        } else if (!shouldBind && hasId) {
          nextArr = curArr.filter(id => id !== finalId);
        }
        if (nextArr.length !== curArr.length) {
          acc[arrKey] = nextArr;
          changedIdentifiers.push(acc.identifier);
        }
      });

      const res = await saveGlobalProjectsToServer();
      if (changedIdentifiers.length > 0) {
        await persistAccountsBatch(changedIdentifiers);
      }
      if (res.success) {
        pendingGroupIdsForCurrentProj = null;
        document.getElementById('projModal').classList.remove('active');
        setZoneExpanded(isWorker ? 'zone2Body' : 'zone3Body', true);
        renderAll();
      } else {
        alert('保存失败');
      }
    });

    loadAccounts();
    
    (function bindClearAutoPlansBtn() {
      const clearBtn = document.getElementById('btnClearAutoPlans');
      if (!clearBtn) return;
      let armed = false;
      let resetTimer = null;

      function resetClearButton() {
        armed = false;
        clearBtn.classList.remove('confirm-danger');
        clearBtn.textContent = '🗑️ 清空计划';
        if (resetTimer) {
          clearTimeout(resetTimer);
          resetTimer = null;
        }
      }

      clearBtn.addEventListener('click', async function (e) {
        e.stopPropagation();
        if (!armed) {
          armed = true;
          clearBtn.classList.add('confirm-danger');
          clearBtn.textContent = '🗑 确认清空';
          resetTimer = setTimeout(resetClearButton, 5000);
          return;
        }

        clearBtn.disabled = true;
        try {
          const res = await fetch('/api/autodeploy', { method: 'DELETE' });
          const data = await res.json();
          if (data.success) {
            alert('✅ 已清除全部自动部署计划！');
          } else {
            alert('❌ 清除失败: ' + (data.error || '未知错误'));
          }
        } catch (err) {
          alert('❌ 请求异常: ' + err.message);
        } finally {
          clearBtn.disabled = false;
          resetClearButton();
        }
      });
    })();
    
  </script>
</body></html>`;
}

// ==================== 部署记录页面 ====================
function getRecordsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>部署记录</title><style>${GLOBAL_STYLE}
    .toolbar-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: nowrap; margin-bottom: 14px; width: 100%; }
    .filter-group { display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; flex: 1 1 auto; min-width: 0; }
    .filter-group input#recSearchInput { flex: 1 1 200px; width: auto; min-width: 140px; max-width: 320px; padding: 7px 10px; font-size: 12.5px; background: #fff; height: 34px; box-sizing: border-box; }
    .filter-group select#recStatusFilter { width: 112px; min-width: 96px; flex-shrink: 0; padding: 7px 8px; font-size: 12.5px; background: #fff; height: 34px; box-sizing: border-box; }
    .filter-group button#btnRefreshRecords { height: 34px; padding: 0 12px; margin: 0; font-size: 12px; white-space: nowrap; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; }

    .page-size-bar { display: inline-flex; align-items: center; gap: 4px; flex-wrap: nowrap; background: #f8fafc; border: 1px solid var(--border); border-radius: 8px; padding: 2px; height: 34px; box-sizing: border-box; flex-shrink: 0; margin: 0 4px; }
    .page-size-btn { height: 28px; line-height: 28px; padding: 0 8px; margin: 0; font-size: 11.5px; background: transparent; color: #475569; border: none; border-radius: 6px; white-space: nowrap; cursor: pointer; transition: 0.15s; box-shadow: none; }
    .page-size-btn:hover { background: #eef2ff; color: var(--primary); }
    .page-size-btn.active { background: var(--primary); color: #fff; font-weight: 600; }

    .export-group { display: inline-flex; align-items: center; gap: 6px; flex-wrap: nowrap; flex-shrink: 0; }
    .export-group button { height: 34px; padding: 0 11px; margin: 0; font-size: 12px; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; }

    @media (max-width: 1024px) {
      .toolbar-row { flex-wrap: wrap; gap: 8px; }

      /* 第 1 行：导出按钮 */
      .export-group { order: 1; width: 100%; margin-left: 0; justify-content: flex-end; }
      .export-group button { flex: 1; }

      /* 第 2 行：搜索栏 + 状态筛选 + 刷新 */
      .filter-group { order: 2; flex-wrap: nowrap; gap: 6px; width: 100%; flex: none; }
      .filter-group input#recSearchInput { flex: 1 1 auto; width: auto; min-width: 0; }
      .filter-group select#recStatusFilter { width: 96px; min-width: 88px; }
      .filter-group button#btnRefreshRecords { padding: 0 10px; }

      /* 第 3 行：每页显示条数按钮 */
      .page-size-bar { order: 3; width: 100%; display: flex; justify-content: space-between; overflow-x: visible; height: 34px; }
      .page-size-btn { flex: 1 1 0; min-width: 0; padding: 0 4px; font-size: 11.5px; text-align: center; }
    }

    .pagination-bar { display: flex; align-items: center; justify-content: center; gap: 6px; flex-wrap: wrap; margin-top: 16px; padding-top: 12px; border-top: 1px solid #f1f5f9; }
    .pagination-bar button { height: 30px; line-height: 1; padding: 0 11px; margin: 0; font-size: 12px; background: #fff; color: var(--text); border: 1px solid var(--border); border-radius: 6px; cursor: pointer; transition: 0.15s; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; }
    .pagination-bar button:hover:not(:disabled) { border-color: var(--primary); color: var(--primary); background: #fff7ed; }
    .pagination-bar button:disabled { opacity: 0.42; cursor: not-allowed; }
    .pagination-info { font-size: 12px; color: #64748b; padding: 0 6px; font-variant-numeric: tabular-nums; white-space: nowrap; }

    .record-list { display: flex; flex-direction: column; gap: 8px; }
    .record-item { border: 1px solid var(--border); border-radius: 10px; background: #fff; overflow: hidden; transition: border-color 0.2s, box-shadow 0.2s; }
    .record-item:hover { border-color: #cbd5e1; box-shadow: 0 2px 6px rgba(15, 23, 42, 0.04); }

    /* 标签式收起条 */
    .record-tag-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 14px; background: #fafbfc; cursor: pointer; user-select: none; transition: background 0.15s; }
    .record-tag-bar:hover { background: #f1f5f9; }
    .record-tag-main { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: 1; min-width: 0; }
    .record-tag-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

    .rec-pill { display: inline-flex; align-items: center; font-size: 12px; line-height: 1.3; padding: 3px 8px; border-radius: 999px; background: #f1f5f9; color: #334155; border: 1px solid #e2e8f0; white-space: nowrap; }
    .rec-pill.seq { background: #eef2ff; color: #3730a3; border-color: #c7d2fe; font-weight: 600; font-variant-numeric: tabular-nums; }
    .rec-pill.time { background: #f8fafc; color: #475569; font-variant-numeric: tabular-nums; }
    .rec-pill.proj { background: #fff7ed; color: #c2410c; border-color: #fed7aa; font-weight: 600; }
    .rec-pill.srv { background: #eff6ff; color: #1d4ed8; border-color: #bfdbfe; }
    .rec-pill.mode { background: #f3e8ff; color: #6d28d9; border-color: #ddd6fe; }
    .rec-pill.dom { background: #ecfdf5; color: #047857; border-color: #a7f3d0; }
    .rec-pill.st-ok { background: #ecfdf5; color: #047857; border-color: #a7f3d0; font-weight: 600; }
    .rec-pill.st-err { background: #fef2f2; color: #b91c1c; border-color: #fecaca; font-weight: 600; }
    .rec-pill.st-run { background: #fffbeb; color: #b45309; border-color: #fde68a; font-weight: 600; }
    .rec-arrow { color: #94a3b8; font-size: 12px; width: 14px; text-align: center; }

    /* 展开后的卡片式详情 */
    .record-card-detail { display: none; padding: 14px 16px; border-top: 1px solid var(--border); background: #fff; }
    .record-card-detail.active { display: block; }
    .detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
    .detail-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; }
    .detail-box.wide { grid-column: 1 / -1; }
    .detail-label { font-size: 11px; color: #64748b; margin-bottom: 3px; word-break: break-all; }
    .detail-val { font-size: 12.5px; color: #1e293b; word-break: break-all; line-height: 1.5; white-space: pre-wrap; }
    .detail-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
    .detail-actions button { padding: 6px 12px; font-size: 12px; }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("📜 部署记录")}

      <div class="toolbar-row">
        <div class="filter-group">
          <input type="text" id="recSearchInput" placeholder="搜索项目/服务器/方式...">
          <select id="recStatusFilter">
            <option value="">全部状态</option>
            <option value="success">成功</option>
            <option value="error">失败</option>
            <option value="running">进行中</option>
          </select>
          <button type="button" id="btnRefreshRecords" class="btn-primary">🔄 刷新</button>
        </div>

        <div class="page-size-bar" id="pageSizeBar">
          <button type="button" class="page-size-btn" data-size="10">10条</button>
          <button type="button" class="page-size-btn" data-size="20">20条</button>
          <button type="button" class="page-size-btn" data-size="50">50条</button>
          <button type="button" class="page-size-btn" data-size="100">100条</button>
          <button type="button" class="page-size-btn" data-size="all">全部</button>
        </div>

        <div class="export-group">
          <button type="button" id="btnExportRecordsJson" class="btn-primary" style="background:#8b5cf6;">📤 导出 JSON</button>
          <button type="button" id="btnExportRecordsXlsx" class="btn-primary" style="background:#10b981;">📊 导出 XLSX</button>
        </div>
      </div>

      <div id="recordList" class="record-list">
        <div style="text-align:center; color:#94a3b8; font-size:13px; padding:20px 0;">正在加载部署记录...</div>
      </div>

      <div id="paginationBar" class="pagination-bar" style="display:none;"></div>

      ${renderNavAndFooter("records")}
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    let recordsData = [];
    const expandedRecordIds = new Set();
    let pageSize = 20;
    let currentPage = 1;

    const FIELD_LABEL_MAP = {
      id: '记录ID',
      key: '记录标识',
      seq: '序号',
      index: '序号',
      time: '部署时间',
      deployedAt: '部署时间',
      createdAt: '创建时间',
      updatedAt: '更新时间',
      timestamp: '时间戳',
      projectName: '项目名称',
      project: '项目名称',
      name: '项目名称',
      workerName: 'Worker名称',
      pageName: 'Pages名称',
      projectType: '项目类型',
      type: '类型',
      identifier: '服务器',
      account: '服务器',
      server: '服务器',
      groupName: '服务器组',
      accountId: '服务器ID',
      status: '状态',
      state: '状态',
      result: '结果',
      success: '是否成功',
      statusText: '状态说明',
      method: '方式',
      mode: '方式',
      deployType: '部署方式',
	  triggerSource: '部署方式',
      kvs: 'KV配置',
      kv: 'KV配置',
      kvItems: 'KV配置',
      kvList: 'KV配置',
      kvConfig: 'KV配置',
      kvBindings: 'KV绑定',
      kvBinding: 'KV变量',
      kvName: 'KV仓库',
      kvAction: 'KV处理方式',
	  kvRepo: 'KV仓库',
      envs: '环境变量',
      env: '环境变量',
	  envValues: '环境变量值',
      envList: '环境变量',
      envVars: '环境变量',
      variables: '环境变量',
      customDomains: '自定义域名',
      customDomain: '自定义域名',
      selectedDomains: '已选域名',
      domain: '域名',
      domains: '域名列表',
      cfDomain: 'CF域名',
      cfDomains: 'CF域名',
      workersDev: 'workers.dev域名',
      subdomain: '子域名',
      codeUrl: '代码源',
      url: '地址',
      sourceUrl: '源地址',
      zipUrl: '压缩包地址',
      scriptUrl: '脚本地址',
      prefix: '缺省前缀',
      defaultPrefix: '缺省前缀',
      message: '详情/消息',
      msg: '详情/消息',
      error: '错误信息',
      errorMsg: '错误信息',
      errMsg: '错误信息',
      reason: '原因说明',
      log: '部署日志',
      logs: '部署日志',
      output: '输出日志',
      details: '详细信息',
      detail: '详细信息',
      duration: '耗时',
      costTime: '耗时',
      elapsed: '耗时',
      raw: '原始数据'
    };

    const WORD_LABEL_MAP = {
      kv: 'KV',
      kvs: 'KV配置',
      items: '项',
      list: '列表',
      config: '配置',
      binding: '绑定',
      bindings: '绑定',
      env: '环境变量',
      envs: '环境变量',
      var: '变量',
      vars: '变量',
      domain: '域名',
      domains: '域名',
      custom: '自定义',
      selected: '已选',
      sub: '子',
      project: '项目',
      worker: 'Worker',
      page: 'Pages',
      pages: 'Pages',
      server: '服务器',
      account: '账户',
      group: '分组',
      status: '状态',
      state: '状态',
      result: '结果',
      success: '成功',
      error: '错误',
      err: '错误',
      msg: '消息',
      message: '消息',
      log: '日志',
      logs: '日志',
      time: '时间',
      date: '日期',
      created: '创建',
      updated: '更新',
      deploy: '部署',
      deployed: '已部署',
      method: '方式',
      mode: '模式',
      type: '类型',
      name: '名称',
      id: 'ID',
      key: '标识',
      url: '地址',
      code: '代码',
      detail: '详情',
      details: '详情',
      duration: '耗时',
      raw: '原始'
    };

    function toChineseFieldName(key) {
      if (key == null) return '未知字段';
      const rawKey = String(key).trim();
      if (!rawKey) return '未知字段';
      if (FIELD_LABEL_MAP[rawKey]) return FIELD_LABEL_MAP[rawKey];
      const lower = rawKey.toLowerCase();
      if (FIELD_LABEL_MAP[lower]) return FIELD_LABEL_MAP[lower];

      const tokens = rawKey
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[^a-zA-Z0-9\\u4e00-\\u9fa5]+/g, '_')
        .split('_')
        .filter(Boolean);

      if (tokens.length > 0 && tokens.every(t => WORD_LABEL_MAP[t.toLowerCase()] || /[\\u4e00-\\u9fa5]/.test(t))) {
        return tokens.map(t => WORD_LABEL_MAP[t.toLowerCase()] || t).join('');
      }
      return rawKey;
    }

    function escapeRecHtml(text) {
      const div = document.createElement('div');
      div.textContent = text == null ? '' : String(text);
      return div.innerHTML;
    }

    function formatRecTime(rec) {
      const raw = rec.time || rec.deployedAt || rec.createdAt || rec.timestamp || '';
      if (!raw) return '-';
      const d = new Date(raw);
      if (isNaN(d.getTime())) return String(raw);
      const pad = n => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
        pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    }

    function getStatusInfo(rec) {
      const s = String(rec.status ?? rec.state ?? rec.result ?? '').toLowerCase();
      if (s === 'running' || s === 'pending' || s === '进行中' || s === '部署中') {
        return { text: '进行中', cls: 'st-run', key: 'running' };
      }
      if (rec.success === false || s === 'error' || s === 'fail' || s === 'failed' || s === '失败') {
        return { text: '失败', cls: 'st-err', key: 'error' };
      }
      if (rec.success === true || s === 'success' || s === 'ok' || s === '成功' || s !== '') {
        return { text: '成功', cls: 'st-ok', key: 'success' };
      }
      return { text: '未知', cls: 'st-run', key: 'running' };
    }

    function getProjectLabel(rec) {
      return rec.projectName || rec.project || rec.workerName || rec.pageName || rec.name || '未命名项目';
    }

    function getServerLabel(rec) {
      return rec.server || rec.identifier || rec.account || rec.groupName || rec.accountId || '默认服务器';
    }
	
	function formatServerTagLabel(serverText) {
      const raw = String(serverText == null ? '' : serverText).trim();
      if (!raw) return '默认服务器';
      const sepIndex = raw.indexOf(' - ');
      const groupId = sepIndex >= 0 ? raw.slice(0, sepIndex) : raw;
      return groupId.trim() || raw;
    }

    function getMethodLabel(rec) {
      const raw = String(rec.method || rec.mode || rec.deployType || rec.type || '').trim();
      if (!raw) return '标准部署';
      const low = raw.toLowerCase();
      if (low === 'worker' || low === 'workers') return 'Worker';
      if (low === 'page' || low === 'pages') return 'Pages';
      return raw;
    }

    function getDomainSummary(rec) {
      const list = [];
      const addDomain = (v) => {
        if (!v) return;
        if (Array.isArray(v)) {
          v.forEach(addDomain);
        } else if (typeof v === 'object') {
          addDomain(v.domain || v.hostname || v.name || v.url);
        } else {
          String(v).split(/[,，;；\\s]+/).map(s => s.trim()).filter(Boolean).forEach(d => {
            if (!list.includes(d)) list.push(d);
          });
        }
      };
      addDomain(rec.customDomains);
      addDomain(rec.customDomain);
      addDomain(rec.selectedDomains);
      addDomain(rec.domain);
      addDomain(rec.domains);
      return list;
    }
	
	function getTriggerSourceLabel(rec) {
      if (!rec || typeof rec !== 'object') return '';
      const list = [];
      const addSource = (v) => {
        if (v === null || v === undefined) return;
        if (Array.isArray(v)) {
          v.forEach(addSource);
        } else if (typeof v === 'object') {
          addSource(v.label || v.name || v.value || v.triggerSource || v.source);
        } else {
          const text = String(v).trim();
          if (text && !list.includes(text)) {
            list.push(text);
          }
        }
      };

      addSource(rec.triggerSource);
      addSource(rec.trigger_source);
      addSource(rec.source);
      return list.join(' / ');
    }
	
    function formatValueForDetail(key, val) {
      if (val === null || val === undefined || val === '') return '-';
      if (Array.isArray(val)) {
        if (val.length === 0) return '-';
        if (key === 'logs' || key === 'log') {
          return val.map(item => typeof item === 'object' ? JSON.stringify(item) : String(item)).join('\\n');
        }
        return val.map(item => typeof item === 'object' ? JSON.stringify(item) : String(item)).join(', ');
      }
      if (typeof val === 'object') {
        return JSON.stringify(val, null, 2);
      }
      return String(val);
    }

    function getFilteredRecords() {
      const kw = (document.getElementById('recSearchInput').value || '').trim().toLowerCase();
      const st = document.getElementById('recStatusFilter').value;

      return recordsData.filter(rec => {
        const statusInfo = getStatusInfo(rec);
        if (st && statusInfo.key !== st) return false;
        if (!kw) return true;
        const hay = [
          getProjectLabel(rec),
          getServerLabel(rec),
          getMethodLabel(rec),
          formatRecTime(rec),
          statusInfo.text,
          getDomainSummary(rec).join(' '),
          JSON.stringify(rec)
        ].join(' ').toLowerCase();
        return hay.includes(kw);
      });
    }

    function syncPageSizeButtons() {
      const targetVal = String(pageSize);
      document.querySelectorAll('#pageSizeBar .page-size-btn').forEach(btn => {
        btn.classList.toggle('active', String(btn.dataset.size) === targetVal);
      });
    }

    function renderPagination(totalItems) {
      const bar = document.getElementById('paginationBar');
      if (!totalItems || pageSize === 'all') {
        bar.style.display = 'none';
        bar.innerHTML = '';
        return;
      }

      const sizeNum = Number(pageSize) || 20;
      const totalPages = Math.max(1, Math.ceil(totalItems / sizeNum));
      if (currentPage > totalPages) currentPage = totalPages;

      const startIdx = (currentPage - 1) * sizeNum + 1;
      const endIdx = Math.min(totalItems, currentPage * sizeNum);

      bar.style.display = 'flex';
      bar.innerHTML =
        '<button type="button" id="btnPageFirst" ' + (currentPage <= 1 ? 'disabled' : '') + '>首页</button>' +
        '<button type="button" id="btnPagePrev" ' + (currentPage <= 1 ? 'disabled' : '') + '>上一页</button>' +
        '<span class="pagination-info">第 ' + currentPage + ' / ' + totalPages + ' 页（显示 ' + startIdx + '-' + endIdx + ' 条，共 ' + totalItems + ' 条）</span>' +
        '<button type="button" id="btnPageNext" ' + (currentPage >= totalPages ? 'disabled' : '') + '>下一页</button>' +
        '<button type="button" id="btnPageLast" ' + (currentPage >= totalPages ? 'disabled' : '') + '>末页</button>';

      document.getElementById('btnPageFirst').addEventListener('click', () => {
        if (currentPage > 1) { currentPage = 1; renderRecords(); }
      });
      document.getElementById('btnPagePrev').addEventListener('click', () => {
        if (currentPage > 1) { currentPage -= 1; renderRecords(); }
      });
      document.getElementById('btnPageNext').addEventListener('click', () => {
        if (currentPage < totalPages) { currentPage += 1; renderRecords(); }
      });
      document.getElementById('btnPageLast').addEventListener('click', () => {
        if (currentPage < totalPages) { currentPage = totalPages; renderRecords(); }
      });
    }

    function renderRecords() {
      syncPageSizeButtons();
      const container = document.getElementById('recordList');
      const filtered = getFilteredRecords();

      if (!filtered.length) {
        container.innerHTML = '<div style="text-align:center; color:#94a3b8; font-size:13px; padding:24px 0;">暂无匹配的部署记录</div>';
        renderPagination(0);
        return;
      }

      let pageItems;
      if (pageSize === 'all') {
        pageItems = filtered.map((rec, idx) => ({ rec, seqNum: idx + 1 }));
      } else {
        const sizeNum = Number(pageSize) || 20;
        const totalPages = Math.max(1, Math.ceil(filtered.length / sizeNum));
        if (currentPage > totalPages) currentPage = totalPages;
        const start = (currentPage - 1) * sizeNum;
        pageItems = filtered.slice(start, start + sizeNum).map((rec, i) => ({ rec, seqNum: start + i + 1 }));
      }

      container.innerHTML = '';
      pageItems.forEach(({ rec, seqNum }, idx) => {
        const recId = String(rec.id || rec.key || ('rec_' + seqNum + '_' + idx));
        const isOpen = expandedRecordIds.has(recId);
        const st = getStatusInfo(rec);
        const timeStr = formatRecTime(rec);
        const projStr = getProjectLabel(rec);
        const srvStr = getServerLabel(rec);
		const srvTagStr = formatServerTagLabel(srvStr);
        const methodStr = getMethodLabel(rec);
        const domains = getDomainSummary(rec);
		const triggerStr = getTriggerSourceLabel(rec);
        const triggerPill = triggerStr
          ? '<span class="rec-pill trg">⚡ ' + escapeRecHtml(triggerStr) + '</span>'
          : '';
        const itemEl = document.createElement('div');
        itemEl.className = 'record-item';

        const domPills = domains.map(d => '<span class="rec-pill dom">🌐 ' + escapeRecHtml(d) + '</span>').join('');

        const TAIL_KEYS = ['kvItems', 'envItems', 'logs'];
		const entries = Object.entries(rec)
		  .filter(([k, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0) && String(v) !== '')
		  .sort(([a], [b]) => {
			const idxA = TAIL_KEYS.indexOf(a);
			const idxB = TAIL_KEYS.indexOf(b);
			if (idxA === -1 && idxB === -1) return 0;
			if (idxA === -1) return -1;
			if (idxB === -1) return 1;
			return idxA - idxB;
		  });
  
        const detailBoxes = entries.map(([k, v]) => {
          const cnLabel = toChineseFieldName(k);
          const formatted = formatValueForDetail(k, v);
          const isWide = k === 'logs' || k === 'log' || formatted.length > 80 || formatted.includes('\\n');
          return '<div class="detail-box' + (isWide ? ' wide' : '') + '">' +
            '<div class="detail-label">' + escapeRecHtml(cnLabel) + '</div>' +
            '<div class="detail-val">' + escapeRecHtml(formatted) + '</div>' +
          '</div>';
        }).join('');

        itemEl.innerHTML =
          '<div class="record-tag-bar" data-rec-id="' + escapeRecHtml(recId) + '">' +
            '<div class="record-tag-main">' +
              '<span class="rec-pill seq">#' + seqNum + '</span>' +
			  '<span class="rec-pill time">🕒 ' + escapeRecHtml(timeStr) + '</span>' +
			  '<span class="rec-pill proj">📦 ' + escapeRecHtml(projStr) + '</span>' +
			  triggerPill + 
              '<span class="rec-pill ' + st.cls + '">' + escapeRecHtml(st.text) + '</span>' +
              '<span class="rec-pill srv">🖥️ ' + escapeRecHtml(srvTagStr) + '</span>' +
              '<span class="rec-pill mode">⚙️ ' + escapeRecHtml(methodStr) + '</span>' +		  
              domPills +
            '</div>' +
            '<div class="record-tag-right">' +
              '<span class="rec-arrow">' + (isOpen ? '▲' : '▼') + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="record-card-detail' + (isOpen ? ' active' : '') + '">' +
            '<div class="detail-grid">' + detailBoxes + '</div>' +
            '<div class="detail-actions">' +
              '<button type="button" class="btn-primary btn-copy-rec" data-rec-idx="' + idx + '">📋 复制详情</button>' +
            '</div>' +
          '</div>';

        container.appendChild(itemEl);
      });

      container.querySelectorAll('.record-tag-bar').forEach(bar => {
        bar.addEventListener('click', function () {
          const id = this.dataset.recId;
          const detail = this.nextElementSibling;
          const next = !detail.classList.contains('active');
          if (next) expandedRecordIds.add(id);
          else expandedRecordIds.delete(id);
          detail.classList.toggle('active', next);
          const arrow = this.querySelector('.rec-arrow');
          if (arrow) arrow.textContent = next ? '▲' : '▼';
        });
      });

      container.querySelectorAll('.btn-copy-rec').forEach(btn => {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          const pItem = pageItems[parseInt(this.dataset.recIdx, 10)];
          const targetRec = pItem ? pItem.rec : null;
          if (!targetRec) return;
          const cnObj = {};
			Object.entries(targetRec).forEach(([k, v]) => {
			  const cnKey = toChineseFieldName(k);
			  if (!(cnKey in cnObj)) {
				cnObj[cnKey] = v;
			  } else {
				cnObj[cnKey + ' (' + k + ')'] = v;
			  }
			});
			const text = JSON.stringify(cnObj, null, 2);
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => alert('✅ 已复制记录详情')).catch(() => fallbackCopy(text));
          } else {
            fallbackCopy(text);
          }
        });
      });

      renderPagination(filtered.length);
    }

    function fallbackCopy(text) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      alert('✅ 已复制记录详情');
    }

    function normalizePageSizeSetting(rawSize) {
      if (rawSize === 'all') return 'all';
      const n = parseInt(rawSize, 10);
      return [10, 20, 50, 100].includes(n) ? n : 20;
    }

    async function loadRecords() {
      const container = document.getElementById('recordList');
      container.innerHTML = '<div style="text-align:center; color:#94a3b8; font-size:13px; padding:20px 0;">正在加载部署记录...</div>';
      try {
        const res = await fetch('/api/records');
        const data = await res.json();
        if (data.success) {
          pageSize = normalizePageSizeSetting(data.defaultRecordPageSize);
          currentPage = 1;
          const rawList = Array.isArray(data.records) ? data.records : [];
          const maxRec = Number.isInteger(data.maxDeployRecords) ? data.maxDeployRecords : null;
          recordsData = (maxRec !== null && maxRec > 0 && rawList.length > maxRec)
            ? rawList.slice(0, maxRec)
            : rawList;
          renderRecords();
        } else {
          container.innerHTML = '<div style="text-align:center; color:#ef4444; font-size:13px; padding:20px 0;">加载失败: ' + escapeRecHtml(data.error || '未知错误') + '</div>';
          renderPagination(0);
        }
      } catch (err) {
        container.innerHTML = '<div style="text-align:center; color:#ef4444; font-size:13px; padding:20px 0;">请求异常: ' + escapeRecHtml(err.message) + '</div>';
        renderPagination(0);
      }
    }

    function downloadFile(filename, content, mimeType) {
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

    function buildExportRows(list) {
      return list.map((rec, idx) => {
        const row = {
          '序号': idx + 1,
          '状态': getStatusInfo(rec).text,
          '部署时间': formatRecTime(rec),
          '项目名称': getProjectLabel(rec),
          '服务器': getServerLabel(rec),
          '方式': getMethodLabel(rec),
          '域名': getDomainSummary(rec).join(', ')
        };
        Object.entries(rec).forEach(([k, v]) => {
          const cnKey = toChineseFieldName(k);
          if (!(cnKey in row)) {
            row[cnKey] = formatValueForDetail(k, v);
          }
        });
        return row;
      });
    }

    function ensureXlsxLoaded() {
      if (typeof XLSX !== 'undefined') return Promise.resolve(true);
      const urls = [
        'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
        'https://cdn.jsdelivr.net/npm/xlsx@0.20.3/dist/xlsx.full.min.js'
      ];
      return new Promise((resolve) => {
        let idx = 0;
        const tryNext = () => {
          if (typeof XLSX !== 'undefined') return resolve(true);
          if (idx >= urls.length) return resolve(false);
          const s = document.createElement('script');
          s.src = urls[idx++];
          s.onload = () => resolve(typeof XLSX !== 'undefined');
          s.onerror = tryNext;
          document.head.appendChild(s);
        };
        tryNext();
      });
    }

    function formatLocalStamp(date) {
      const dObj = date || new Date();
      const pad = n => String(n).padStart(2, '0');
      const y = dObj.getFullYear();
      const m = pad(dObj.getMonth() + 1);
      const d = pad(dObj.getDate());
      const hh = pad(dObj.getHours());
      const mm = pad(dObj.getMinutes());
      const ss = pad(dObj.getSeconds());
      return '' + y + m + d + '-' + hh + mm + ss;
    }

    async function exportRecordsXlsx(rows) {
      if (!rows.length) return alert('暂无可导出的记录');
      const ok = await ensureXlsxLoaded();
      if (!ok || typeof XLSX === 'undefined') {
        alert('未检测到 XLSX 导出组件，且未能从网络加载 SheetJS');
        return;
      }
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, '部署记录');
      const stamp = formatLocalStamp();
      XLSX.writeFile(wb, 'deploy_records_' + stamp + '.xlsx');
    }

    document.getElementById('recSearchInput').addEventListener('input', () => { currentPage = 1; renderRecords(); });
    document.getElementById('recStatusFilter').addEventListener('change', () => { currentPage = 1; renderRecords(); });
    document.getElementById('btnRefreshRecords').addEventListener('click', loadRecords);

    document.querySelectorAll('#pageSizeBar .page-size-btn').forEach(btn => {
      btn.addEventListener('click', function () {
        const val = this.dataset.size;
        pageSize = val === 'all' ? 'all' : (parseInt(val, 10) || 20);
        currentPage = 1;
        renderRecords();
      });
    });
	
	function localizeJsonValue(val, keyToCnLabel, cnCollisionSet) {
      if (Array.isArray(val)) {
        return val.map(item => localizeJsonValue(item, keyToCnLabel, cnCollisionSet));
      }
      if (val && typeof val === 'object') {
        const out = {};
        Object.entries(val).forEach(([k, v]) => {
          const baseCn = keyToCnLabel.get(k) || toChineseFieldName(k);
          const finalKey = cnCollisionSet.has(baseCn) ? (baseCn + ' (' + k + ')') : baseCn;
          if (!(finalKey in out)) {
            out[finalKey] = localizeJsonValue(v, keyToCnLabel, cnCollisionSet);
          } else {
            out[baseCn + ' (' + k + ')'] = localizeJsonValue(v, keyToCnLabel, cnCollisionSet);
          }
        });
        return out;
      }
      return val;
    }

    function buildLocalizedJsonRecords(list) {
      const keyToCnLabel = new Map();
      const cnToRawKeys = new Map();

      const collectKeys = (node) => {
        if (Array.isArray(node)) {
          node.forEach(collectKeys);
          return;
        }
        if (node && typeof node === 'object') {
          Object.keys(node).forEach((k) => {
            const cn = keyToCnLabel.get(k) || toChineseFieldName(k);
            keyToCnLabel.set(k, cn);
            if (!cnToRawKeys.has(cn)) cnToRawKeys.set(cn, new Set());
            cnToRawKeys.get(cn).add(k);
            collectKeys(node[k]);
          });
        }
      };

      collectKeys(list);

      const cnCollisionSet = new Set();
      cnToRawKeys.forEach((rawSet, cn) => {
        if (rawSet.size > 1) cnCollisionSet.add(cn);
      });

      return list.map(rec => localizeJsonValue(rec, keyToCnLabel, cnCollisionSet));
    }
	
    document.getElementById('btnExportRecordsJson').addEventListener('click', () => {
      const list = getFilteredRecords();
      if (!list.length) return alert('暂无可导出的记录');
      const localizedList = buildLocalizedJsonRecords(list);
      const stamp = formatLocalStamp();
      downloadFile('deploy_records_' + stamp + '.json', JSON.stringify(localizedList, null, 2), 'application/json;charset=utf-8');
    });

    document.getElementById('btnExportRecordsXlsx').addEventListener('click', async () => {
      const list = getFilteredRecords();
      const rows = buildExportRows(list);
      await exportRecordsXlsx(rows);
    });

    loadRecords();
  </script>
</body></html>`;
}
