/* 灵光库 v2 · js/sync.js
 * GitHub Contents API + Commits API 客户端：UTF-8 Base64 编解码、409 条目级自动合并、Commit 历史拉取与快照读取
 */
(function (root) {
  'use strict';

  function encodeBase64Utf8(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }

  function decodeBase64Utf8(b64) {
    var clean = String(b64 || '').replace(/\s+/g, '');
    var bin = atob(clean);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function buildHeaders(token) {
    var h = {
      'Accept': 'application/vnd.github+json'
    };
    if (token) {
      h['Authorization'] = 'Bearer ' + token.trim();
    }
    return h;
  }

  function encodeRepoPath(path) {
    return String(path || 'IDEAS.md')
      .replace(/^\/+/, '')
      .split('/')
      .map(encodeURIComponent)
      .join('/');
  }

  function explainHttpStatus(status) {
    if (status === 401) return 'Token 无效或已过期 (401)';
    if (status === 403) return '无仓库读写权限或触发限流 (403)';
    if (status === 404) return '仓库或分支不存在 (404)';
    if (status === 409) return '远端版本冲突 (409)';
    if (status === 422) return 'SHA 校验不匹配 (422)';
    return '请求失败 (' + status + ')';
  }

  async function pullFile(cfg, filePath) {
    var branch = (cfg.branch || 'main').trim();
    var url = 'https://api.github.com/repos/' +
      encodeURIComponent(cfg.owner.trim()) + '/' +
      encodeURIComponent(cfg.repo.trim()) + '/contents/' +
      encodeRepoPath(filePath) + '?ref=' + encodeURIComponent(branch);

    var res = await fetch(url, {
      method: 'GET',
      headers: buildHeaders(cfg.token),
      cache: 'no-store'
    });

    if (res.status === 404) {
      return { exists: false, sha: '', content: '' };
    }
    if (!res.ok) {
      throw new Error(explainHttpStatus(res.status));
    }

    var json = await res.json();
    return {
      exists: true,
      sha: json.sha || '',
      content: decodeBase64Utf8(json.content || '')
    };
  }

  /* 条目级无损合并：用于推送遇到 409 时将远端并发改动与本地改动自动融合 */
  function mergeBoardStates(localBoard, remoteBoard) {
    var MD = root.IdeaPool.Markdown;
    var remoteById = {};
    var remoteSecById = {};

    MD.SECTIONS.forEach(function (sec) {
      (remoteBoard[sec] || []).forEach(function (it) {
        remoteById[it.id] = it;
        remoteSecById[it.id] = sec;
      });
    });

    var placedIds = {};
    var merged = {
      tagOrder: (localBoard.tagOrder || []).slice(),
      todo: [],
      pool: [],
      ice: [],
      done: []
    };

    (remoteBoard.tagOrder || []).forEach(function (t) {
      if (merged.tagOrder.indexOf(t) === -1) merged.tagOrder.push(t);
    });

    // 1. 先保留本地各栏顺序与本地修改内容
    MD.SECTIONS.forEach(function (sec) {
      (localBoard[sec] || []).forEach(function (localItem) {
        placedIds[localItem.id] = true;
        merged[sec].push(MD.normalizeItem(localItem, sec));
      });
    });

    // 2. 将远端新增（本地不存在同 ID 且标题不完全相同）的条目并入对应栏顶部
    var localTitles = {};
    MD.SECTIONS.forEach(function (sec) {
      merged[sec].forEach(function (it) {
        localTitles[it.text.trim().toLowerCase()] = true;
      });
    });

    MD.SECTIONS.forEach(function (sec) {
      var additions = [];
      (remoteBoard[sec] || []).forEach(function (remItem) {
        var normTitle = remItem.text.trim().toLowerCase();
        if (!placedIds[remItem.id] && !localTitles[normTitle]) {
          placedIds[remItem.id] = true;
          additions.push(MD.normalizeItem(remItem, sec));
        }
      });
      if (additions.length > 0) {
        merged[sec] = additions.concat(merged[sec]);
      }
    });

    return merged;
  }

  async function pushFileWithAutoMerge(cfg, filePath, localBoard, knownSha, commitMsg) {
    var MD = root.IdeaPool.Markdown;
    var branch = (cfg.branch || 'main').trim();
    var url = 'https://api.github.com/repos/' +
      encodeURIComponent(cfg.owner.trim()) + '/' +
      encodeURIComponent(cfg.repo.trim()) + '/contents/' +
      encodeRepoPath(filePath);

    async function doPut(mdText, shaToUse, message) {
      var payload = {
        message: message || 'sync: 更新灵光库',
        content: encodeBase64Utf8(mdText),
        branch: branch
      };
      if (shaToUse) payload.sha = shaToUse;

      return await fetch(url, {
        method: 'PUT',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildHeaders(cfg.token)),
        body: JSON.stringify(payload)
      });
    }

    var initialMd = MD.toMarkdown(localBoard);
    var firstRes = await doPut(initialMd, knownSha, commitMsg);

    if (firstRes.ok) {
      var okJson = await firstRes.json();
      return {
        sha: (okJson.content && okJson.content.sha) || '',
        mergedBoard: null,
        finalMd: initialMd
      };
    }

    // 遇到 409 / 422 远端变更：自动拉取最新远端并执行四区条目级合并再推送
    if (firstRes.status === 409 || firstRes.status === 422) {
      var latestRemote = await pullFile(cfg, filePath);
      var remoteBoard = latestRemote.exists ? MD.parseMarkdown(latestRemote.content) : null;
      var boardToSave = remoteBoard ? mergeBoardStates(localBoard, remoteBoard) : localBoard;
      var mergedMd = MD.toMarkdown(boardToSave);

      var retryRes = await doPut(mergedMd, latestRemote.sha, (commitMsg || 'sync') + ' (auto-merged)');
      if (!retryRes.ok) {
        throw new Error(explainHttpStatus(retryRes.status));
      }
      var retryJson = await retryRes.json();
      return {
        sha: (retryJson.content && retryJson.content.sha) || '',
        mergedBoard: boardToSave,
        finalMd: mergedMd
      };
    }

    throw new Error(explainHttpStatus(firstRes.status));
  }

  async function fetchCommitHistory(cfg, filePath, limit) {
    var branch = (cfg.branch || 'main').trim();
    var perPage = limit || 15;
    var url = 'https://api.github.com/repos/' +
      encodeURIComponent(cfg.owner.trim()) + '/' +
      encodeURIComponent(cfg.repo.trim()) +
      '/commits?path=' + encodeURIComponent(filePath) +
      '&sha=' + encodeURIComponent(branch) +
      '&per_page=' + perPage;

    var res = await fetch(url, {
      method: 'GET',
      headers: buildHeaders(cfg.token),
      cache: 'no-store'
    });

    if (!res.ok) {
      throw new Error(explainHttpStatus(res.status));
    }

    var arr = await res.json();
    return (arr || []).map(function (c) {
      var msg = (c.commit && c.commit.message) ? c.commit.message.split('\n')[0] : '更新';
      var dateStr = (c.commit && c.commit.author && c.commit.author.date) || '';
      return {
        sha: c.sha,
        shortSha: String(c.sha || '').slice(0, 7),
        message: msg,
        dateIso: dateStr,
        source: 'github'
      };
    });
  }

  async function fetchSnapshotAtCommit(cfg, filePath, commitSha) {
    var url = 'https://api.github.com/repos/' +
      encodeURIComponent(cfg.owner.trim()) + '/' +
      encodeURIComponent(cfg.repo.trim()) + '/contents/' +
      encodeRepoPath(filePath) + '?ref=' + encodeURIComponent(commitSha);

    var res = await fetch(url, {
      method: 'GET',
      headers: buildHeaders(cfg.token),
      cache: 'no-store'
    });

    if (!res.ok) {
      throw new Error(explainHttpStatus(res.status));
    }
    var json = await res.json();
    return decodeBase64Utf8(json.content || '');
  }


  async function pushRawTextFile(cfg, filePath, rawText, commitMsg) {
    var existing = await pullFile(cfg, filePath);
    var branch = (cfg.branch || 'main').trim();
    var url = 'https://api.github.com/repos/' +
      encodeURIComponent(cfg.owner.trim()) + '/' +
      encodeURIComponent(cfg.repo.trim()) + '/contents/' +
      encodeRepoPath(filePath);

    var payload = {
      message: commitMsg || ('sync: update ' + filePath),
      content: encodeBase64Utf8(rawText),
      branch: branch
    };
    if (existing.exists && existing.sha) {
      payload.sha = existing.sha;
    }

    var res = await fetch(url, {
      method: 'PUT',
      headers: Object.assign({ 'Content-Type': 'application/json' }, buildHeaders(cfg.token)),
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(explainHttpStatus(res.status));
    return await res.json();
  }

  function isFolderPath(p) {
    var s = String(p || '').trim();
    return Boolean(s) && !/\.md$/i.test(s);
  }

  function normalizeFolderPath(p) {
    return String(p || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  }

  async function listFolderMarkdownFiles(cfg, folderPath) {
    var clean = normalizeFolderPath(folderPath);
    var branch = (cfg.branch || 'main').trim();
    var url = 'https://api.github.com/repos/' +
      encodeURIComponent(cfg.owner.trim()) + '/' +
      encodeURIComponent(cfg.repo.trim()) + '/contents/' +
      encodeRepoPath(clean) + '?ref=' + encodeURIComponent(branch);

    var res = await fetch(url, {
      method: 'GET',
      headers: buildHeaders(cfg.token),
      cache: 'no-store'
    });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(explainHttpStatus(res.status));
    var list = await res.json();
    if (!Array.isArray(list)) return [];
    return list
      .filter(function (f) { return f && f.type === 'file' && /\.md$/i.test(f.name); })
      .map(function (f) { return { name: f.name, path: f.path, sha: f.sha || '' }; });
  }

  async function pullFolderBoard(cfg, folderPath) {
    var MD = root.IdeaPool.Markdown;
    var files = await listFolderMarkdownFiles(cfg, folderPath);
    if (!files.length) {
      return { exists: false, files: {}, board: { tagOrder: [], todo: [], pool: [], ice: [], done: [] } };
    }

    var pulledArr = await Promise.all(files.map(function (f) {
      return pullFile(cfg, f.path).then(function (r) {
        return { name: f.name, path: f.path, sha: r.sha || f.sha, content: r.content || '' };
      });
    }));

    var mergedBoard = { tagOrder: [], todo: [], pool: [], ice: [], done: [] };
    var fileMap = {};
    pulledArr.forEach(function (entry) {
      fileMap[entry.name] = { path: entry.path, sha: entry.sha, content: entry.content };
      var sub = MD.parseMarkdown(entry.content);
      (sub.tagOrder || []).forEach(function (t) {
        if (mergedBoard.tagOrder.indexOf(t) === -1) mergedBoard.tagOrder.push(t);
      });
      MD.SECTIONS.forEach(function (sec) {
        (sub[sec] || []).forEach(function (it) {
          mergedBoard[sec].push(it);
        });
      });
    });

    return { exists: true, files: fileMap, board: mergedBoard };
  }

  root.IdeaPool = root.IdeaPool || {};
  root.IdeaPool.Sync = {
    isFolderPath: isFolderPath,
    normalizeFolderPath: normalizeFolderPath,
    pullFile: pullFile,
    pullFolderBoard: pullFolderBoard,
    pushFileWithAutoMerge: pushFileWithAutoMerge,
    fetchCommitHistory: fetchCommitHistory,
    fetchSnapshotAtCommit: fetchSnapshotAtCommit,
    mergeBoardStates: mergeBoardStates,
    pushRawTextFile: pushRawTextFile
  };
})(window);
