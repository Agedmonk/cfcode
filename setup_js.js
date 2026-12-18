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
