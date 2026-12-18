// ==================== Cloudflare 部署工具 - JavaScript 程序 ====================
// 部署为独立 Worker 并绑定子域（例如 js.example.com），在主程序开头配置其地址。
// 根据 ?p= 页面参数返回：全局脚本 + 对应页面的专属脚本，保证与原内联脚本完全一致。
const CURRENT_VERSION = "1.7.202612181606"; // 与主程序版本号保持一致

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
      fetch('/api/system').then(r => r.json()).then(d => {
        if (d.success) {
          cachedAccs = d.accounts || [];
          cachedWProjs = d.workerProjects || [];
        }
      }).catch(() => {});

      fetch('https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/version_setup.json')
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
        const appendLog = (text) => {
          if (output) {
            output.value += text;
            output.scrollTop = output.scrollHeight;
          }
        };

        if (output) {
          output.value = '准备自动更新系统 (setup-main, setup-js)...\\n';
          output.scrollTop = output.scrollHeight;
        }

        const targets = [
          {
            workerName: 'setup-main',
            codeUrl: 'https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/setup_main.js'
          },
          {
            workerName: 'setup-js',
            codeUrl: 'https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/setup_js.js'
          }
        ];

        const domain = window.location.hostname;
        const installProjs = cachedWProjs.filter(w => w.name === 'setup-main' || w.name === 'setup-js');
        let targetAcc = cachedAccs.find(a => domain.includes(a.identifier) || (a.identifier && a.identifier.includes(domain)) || (a.domain && domain.endsWith(a.domain)));
        if (!targetAcc && installProjs.length > 0) {
          const projIds = installProjs.map(p => p.id);
          targetAcc = cachedAccs.find(a => Array.isArray(a.attachedWorkers) && a.attachedWorkers.some(id => projIds.includes(id)));
        }
        if (!targetAcc && cachedAccs.length > 0) targetAcc = cachedAccs[0];

        if (!targetAcc) {
          alert('无法定位部署账户，请先在【系统设置】中配置相关 AccountID 及 Token。');
          return;
        }

        const activeTok = (Array.isArray(targetAcc.apiTokens) && (targetAcc.apiTokens.find(t => t.active)?.value || targetAcc.apiTokens[0]?.value)) || targetAcc.token || '';
        const results = [];

        for (const target of targets) {
          appendLog('\\n--- 开始更新 ' + target.workerName + ' ---\\n');
          const payload = {
            accountId: targetAcc.accountId,
            apiToken: activeTok,
            kvs: [],
            workerName: target.workerName,
            codeUrl: target.codeUrl,
            cfDomain: targetAcc.cfDomain === true,
            triggerSource: '系统在线更新'
          };

          try {
            const res = await fetch('/api/deploy-worker', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            });
            const data = await res.json();
            appendLog((data.logs || []).join('\\n') + '\\n');
            if (data.success) {
              results.push({ name: target.workerName, ok: true });
            } else {
              const errMsg = data.error || '未知错误';
              results.push({ name: target.workerName, ok: false, error: errMsg });
              appendLog('❌ ' + target.workerName + ' 更新失败: ' + errMsg + '\\n');
            }
          } catch (err) {
            results.push({ name: target.workerName, ok: false, error: err.message });
            appendLog('[错误] ' + target.workerName + ': ' + err.message + '\\n');
          }
        }

        const allSuccess = results.every(r => r.ok);
        const summary = results.map(r => r.name + (r.ok ? '成功' : ('失败(' + r.error + ')'))).join('；');

        if (output) {
          appendLog(allSuccess
            ? '\\n✅ 全部项目更新成功（' + summary + '）！请稍候刷新页面即可生效。'
            : '\\n⚠️ 更新完成但存在失败项（' + summary + '）。');
        } else {
          alert(allSuccess
            ? '✅ 全部项目更新成功！请稍候刷新页面生效。'
            : ('❌ 部分或全部更新失败: ' + summary));
        }
      });
    }
  })();
`;

const PAGE_SCRIPTS = {
  login: ``,
  projects: `    (function () {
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
        const res = await fetch('/api/system');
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
    })();`,
  dashboard: `    let allAccounts = [];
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
      const res = await fetch('/api/system');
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

    loadAccounts();`,
  single: `    let uploadedWorkerFileName = '';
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
        const res = await fetch('/api/system');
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
	`,
  autodeploy: `    (function () {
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
          const res = await fetch('/api/automatic', {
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
          const res = await fetch('/api/automatic/run', { method: 'POST' });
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
        const [accRes, autoRes] = await Promise.all([fetch('/api/system'), fetch('/api/automatic')]);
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
    })();`,
  accounts: `    const ICONS = ${JSON.stringify(ICONS)};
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
        await fetch('/api/system', {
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

      const res = await fetch('/api/automatic/settings', {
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
        fetch('/api/system'),
        fetch('/api/automatic').catch(() => null)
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
      await fetch('/api/system/reorder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accounts }) });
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

    // ==================== 渲染第一区：服务器 ====================
    function renderAccounts() {
      const container = document.getElementById('accountList');
      container.innerHTML = '';
      if (accounts.length === 0) { container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:10px 0;">暂无服务器，请点击右上角添加。</p>'; return; }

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
        e.stopPropagation(); if (confirm('删除服务器 ' + b.dataset.id + '？')) { await fetch('/api/system?identifier=' + encodeURIComponent(b.dataset.id), { method: 'DELETE' }); loadAccounts(); }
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
      const data = await (await fetch('/api/system/backup', { method: 'POST' })).json();
      alert(data.success ? '✅ 成功！文件名: ' + data.key : '❌ 失败');
    });
    document.getElementById('btnExport').addEventListener('click', () => window.location.href = '/api/system/export');
    document.getElementById('btnShowRestore').addEventListener('click', async () => {
      const data = await (await fetch('/api/system/backup')).json();
      if (!data.success || !data.backups.length) return alert('未找到备份');
      const sel = document.getElementById('backupSelect'); sel.innerHTML = '';
      data.backups.sort().reverse().forEach(b => sel.appendChild(new Option(b, b)));
      document.getElementById('restoreModal').classList.add('active');
    });
    document.getElementById('btnConfirmRestore').addEventListener('click', async () => {
      const key = document.getElementById('backupSelect').value; if (!key || !confirm('将覆盖所有配置！确认？')) return;
      const data = await (await fetch('/api/system/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) })).json();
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
          const data = await (await fetch('/api/system/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) })).json();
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

    /* 第一区：服务器新增/编辑弹窗 */
    function openAddAccount() {
      editingIdentifier = null;
      resetModalCollapsesToDefaultCollapsed();
      document.getElementById('modalTitle').textContent = '添加服务器';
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
      document.getElementById('modalTitle').textContent = '编辑服务器: ' + id;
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

      const data = await (await fetch('/api/system', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })).json();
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
          const res = await fetch('/api/automatic', { method: 'DELETE' });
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
    `,
  records: `    let recordsData = [];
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
      groupName: '服务器',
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

    loadRecords();`,
};

export default {
  async fetch(request) {
    const page = new URL(request.url).searchParams.get("p") || "projects";
    const extra = Object.prototype.hasOwnProperty.call(PAGE_SCRIPTS, page) ? PAGE_SCRIPTS[page] : PAGE_SCRIPTS.projects;
    const body = extra ? "\n    " + GLOBAL_SCRIPT + "\n" + extra + "\n  " : GLOBAL_SCRIPT;
    return new Response(body, {
      headers: {
        "Content-Type": "application/javascript; charset=UTF-8",
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*"
      }
    });
  }
};
