// ============================================================
//  こはる（北海道編） Googleドライブ同期モジュール
//  js/drive-sync.js
//
//  保存先：利用者本人のGoogleドライブのアプリ専用領域（appDataFolder）
//  - しろちゃんや他者のサーバーには一切データを送らない
//  - アクセストークンはメモリ内のみ（localStorageには保存しない）
//  - localStorage に保存するセッション印は koharu_drive_session のみ
//  - Google Cloud の OAuth クライアントID は「こはる」専用プロジェクトの値を設定する
//    （howto-v2 等の別アプリとは分離する）
// ============================================================

(function (root) {
  'use strict';

  const GOOGLE_CLIENT_ID = '879292046145-7qvl58irabj03jjtc2os6srbarrmol7i.apps.googleusercontent.com';
  const SCOPE = 'openid email https://www.googleapis.com/auth/drive.appdata';
  const SESSION_KEY = 'koharu_drive_session';
  const PROFILE_FILE = 'koharu_profile.json';
  const DRAFT_PREFIX = 'koharu_img_draft_';
  const DEST_IMG_PREFIX = 'koharu_img_dest_';
  const TRIP_IMG_PREFIX = 'koharu_img_';
  let _imgOpQueue = Promise.resolve();
  const FORMAT_VERSION = 1;
  const MAX_RECORDS = 30;
  const MAX_DELETED = 50;
  const TOKEN_MARGIN_MS = 60 * 1000;

  let _accessToken = null;
  let _tokenExpiresAt = 0;
  let _scriptPromise = null;
  let _statusListeners = [];
  let _status = {
    state: 'idle', // 'idle' | 'signed-out' | 'signed-in' | 'syncing' | 'synced' | 'offline' | 'error' | 'not-configured' | 'reauth'
    message: '',
    lastSyncAt: '',
    email: '',
    name: '',
  };

  function getMock() {
    return root.__KOHARU_DRIVE_MOCK__ || null;
  }

  function getClientId() {
    const mock = getMock();
    if (mock && mock.clientId) return String(mock.clientId);
    return GOOGLE_CLIENT_ID.trim();
  }

  function isConfigured() {
    return Boolean(getClientId());
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object') return null;
      return {
        email: typeof obj.email === 'string' ? obj.email : '',
        name: typeof obj.name === 'string' ? obj.name : '',
        lastSyncAt: typeof obj.lastSyncAt === 'string' ? obj.lastSyncAt : '',
      };
    } catch (e) {
      return null;
    }
  }

  function saveSession(session) {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        email: session.email || '',
        name: session.name || '',
        lastSyncAt: session.lastSyncAt || '',
      }));
    } catch (e) {}
  }

  function clearSession() {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch (e) {}
  }

  function emitStatus(patch) {
    _status = Object.assign({}, _status, patch);
    _statusListeners.forEach((fn) => {
      try { fn(Object.assign({}, _status)); } catch (e) {}
    });
  }

  function onStatusChange(fn) {
    if (typeof fn !== 'function') return;
    _statusListeners.push(fn);
    try { fn(Object.assign({}, _status)); } catch (e) {}
  }

  function loadGisScript() {
    if (getMock()) return Promise.resolve();
    if (_scriptPromise) return _scriptPromise;
    _scriptPromise = new Promise((resolve, reject) => {
      if (root.google && root.google.accounts && root.google.accounts.oauth2) {
        resolve();
        return;
      }
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        _scriptPromise = null;
        reject(new Error('gsi-load-failed'));
      };
      document.head.appendChild(s);
    });
    return _scriptPromise;
  }

  function preload() {
    if (!isConfigured() || getMock()) return;
    loadGisScript().catch(() => {});
  }

  function hasDriveScope(tok) {
    if (!tok || !tok.scope) return false;
    return String(tok.scope).split(/\s+/).includes('https://www.googleapis.com/auth/drive.appdata');
  }

  async function requestTokenRaw(prompt) {
    const mock = getMock();
    if (mock && typeof mock.requestToken === 'function') {
      return await mock.requestToken(prompt);
    }
    await loadGisScript();
    const clientId = getClientId();
    if (!clientId) throw new Error('not-configured');
    return await new Promise((resolve, reject) => {
      const client = root.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPE,
        prompt: prompt === undefined ? 'select_account' : prompt,
        callback: (resp) => {
          if (resp && resp.access_token) resolve(resp);
          else reject(new Error((resp && resp.error) || 'no-token'));
        },
        error_callback: (err) => reject(new Error((err && err.type) || 'token-error')),
      });
      client.requestAccessToken();
    });
  }

  async function fetchUserInfo(accessToken) {
    const mock = getMock();
    if (mock && typeof mock.fetchUserInfo === 'function') {
      return await mock.fetchUserInfo(accessToken);
    }
    const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: 'Bearer ' + accessToken },
    });
    if (!r.ok) throw new Error('userinfo-' + r.status);
    const j = await r.json();
    return {
      email: String(j.email || '').toLowerCase(),
      name: String(j.name || ''),
    };
  }

  function storeToken(resp) {
    _accessToken = resp.access_token;
    const expiresInSec = Number(resp.expires_in) > 0 ? Number(resp.expires_in) : 3600;
    _tokenExpiresAt = Date.now() + expiresInSec * 1000;
  }

  function clearToken() {
    _accessToken = null;
    _tokenExpiresAt = 0;
  }

  async function ensureToken(interactive) {
    if (_accessToken && Date.now() < _tokenExpiresAt - TOKEN_MARGIN_MS) {
      return _accessToken;
    }
    try {
      const tok = await requestTokenRaw('');
      if (!hasDriveScope(tok)) throw new Error('drive-scope-missing');
      storeToken(tok);
      return _accessToken;
    } catch (silentErr) {
      if (!interactive) {
        const err = new Error('auth-required');
        err.cause = silentErr;
        err.status = 401;
        throw err;
      }
      const tok = await requestTokenRaw('select_account');
      if (!hasDriveScope(tok)) throw new Error('drive-scope-missing');
      storeToken(tok);
      return _accessToken;
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('blob-read-failed'));
      reader.readAsDataURL(blob);
    });
  }

  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl || '').split(',');
    const meta = parts[0] || 'data:image/jpeg;base64';
    const b64 = parts[1] || '';
    const mimeMatch = meta.match(/data:([^;]+)/);
    const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mimeType });
  }

  class DriveRest {
    constructor(tokenProvider) {
      this._token = tokenProvider;
    }

    async _fetch(url, opts) {
      const send = async (forceRefresh) => {
        if (forceRefresh) clearToken();
        const token = await this._token(false);
        return await fetch(url, Object.assign({}, opts, {
          headers: Object.assign({ Authorization: 'Bearer ' + token }, (opts && opts.headers) || {}),
        }));
      };
      let res = await send(false);
      if (res.status === 401) res = await send(true);
      if (!res.ok) {
        const err = new Error('drive-' + res.status);
        err.status = res.status;
        throw err;
      }
      return res;
    }

    async list() {
      const out = [];
      let pageToken = '';
      do {
        const q = 'spaces=appDataFolder&pageSize=200&fields=nextPageToken,files(id,name,modifiedTime)'
          + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
        const res = await this._fetch('https://www.googleapis.com/drive/v3/files?' + q);
        const j = await res.json();
        (j.files || []).forEach((f) => out.push(f));
        pageToken = j.nextPageToken || '';
      } while (pageToken);
      return out;
    }

    async readJson(id) {
      const res = await this._fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?alt=media');
      return await res.json();
    }

    async readDataUrl(id) {
      const res = await this._fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?alt=media');
      const blob = await res.blob();
      return await blobToDataUrl(blob);
    }

    async createMultipart(name, mimeType, bodyContent) {
      const boundary = 'koharu' + Math.random().toString(36).slice(2);
      const meta = { name, parents: ['appDataFolder'], mimeType };
      const head = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'
        + JSON.stringify(meta) + '\r\n--' + boundary + '\r\nContent-Type: ' + mimeType + '\r\n\r\n';
      const tail = '\r\n--' + boundary + '--';
      const body = typeof bodyContent === 'string'
        ? head + bodyContent + tail
        : new Blob([head, bodyContent, tail], { type: 'multipart/related; boundary=' + boundary });
      const res = await this._fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime',
        {
          method: 'POST',
          headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
          body,
        }
      );
      return await res.json();
    }

    async updateMedia(id, mimeType, bodyContent) {
      const res = await this._fetch(
        'https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(id) + '?uploadType=media&fields=id,name,modifiedTime',
        {
          method: 'PATCH',
          headers: { 'Content-Type': mimeType },
          body: bodyContent,
        }
      );
      return await res.json();
    }

    async remove(id) {
      try {
        await this._fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id), { method: 'DELETE' });
      } catch (e) {
        if (e.status !== 404) throw e;
      }
    }
  }

  function getRest() {
    const mock = getMock();
    if (mock && mock.rest) return mock.rest;
    return new DriveRest(ensureToken);
  }

  async function findFileMap(rest) {
    const files = await rest.list();
    const map = {};
    (files || []).forEach((f) => {
      if (!f || !f.name) return;
      if (!map[f.name] || String(f.modifiedTime || '') >= String(map[f.name].modifiedTime || '')) {
        map[f.name] = f;
      }
    });
    return map;
  }

  async function upsertJsonFile(rest, fileMap, name, obj) {
    const json = JSON.stringify(obj);
    const existing = fileMap[name];
    if (existing && existing.id) {
      const updated = await rest.updateMedia(existing.id, 'application/json; charset=UTF-8', json);
      fileMap[name] = Object.assign({}, existing, updated);
      return fileMap[name];
    }
    const created = await rest.createMultipart(name, 'application/json; charset=UTF-8', json);
    fileMap[name] = created;
    return created;
  }

  async function upsertImageFile(rest, fileMap, name, dataUrl) {
    const blob = dataUrlToBlob(dataUrl);
    const mimeType = blob.type || 'image/jpeg';
    const existing = fileMap[name];
    if (existing && existing.id) {
      const updated = await rest.updateMedia(existing.id, mimeType, blob);
      fileMap[name] = Object.assign({}, existing, updated);
      return fileMap[name];
    }
    const created = await rest.createMultipart(name, mimeType, blob);
    fileMap[name] = created;
    return created;
  }

  async function removeFileByName(rest, fileMap, name) {
    const existing = fileMap[name];
    if (!existing || !existing.id) return;
    await rest.remove(existing.id);
    delete fileMap[name];
  }

  function sanitizeDeletedList(arr, maxLen) {
    const out = [];
    const seen = new Set();
    (Array.isArray(arr) ? arr : []).forEach((item) => {
      const v = String(item || '').trim();
      if (!v || seen.has(v)) return;
      seen.add(v);
      out.push(v);
    });
    return out.slice(0, maxLen || MAX_DELETED);
  }

  function normalizeRecord(r) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string') return null;
    const updatedTs = r.updatedAtMs || (r.updatedAt ? Date.parse(r.updatedAt) : 0) || 0;
    return Object.assign({}, r, {
      region: r.region || 'hokkaido',
      updatedAt: r.updatedAt || new Date().toISOString().slice(0, 10),
      updatedAtMs: updatedTs,
    });
  }

  function mergeProfiles(localSnap, remoteSnap) {
    const local = localSnap && typeof localSnap === 'object' ? localSnap : {};
    const remote = remoteSnap && typeof remoteSnap === 'object' ? remoteSnap : {};

    // 削除済みリスト（新しい操作を優先して結合）
    const deletedRecordIds = sanitizeDeletedList(
      [].concat(local.deletedRecordIds || [], remote.deletedRecordIds || []),
      MAX_DELETED
    );
    const deletedRecSet = new Set(deletedRecordIds);

    const deletedChecklistMap = {};
    const mergeDeletedChecklist = (src) => {
      if (Array.isArray(src)) {
        src.forEach((item) => {
          const k = String(item || '').trim();
          if (k && deletedChecklistMap[k] == null) deletedChecklistMap[k] = 0;
        });
      } else if (src && typeof src === 'object') {
        Object.keys(src).forEach((k) => {
          const t = Number(src[k]) || 0;
          if (deletedChecklistMap[k] == null || t > deletedChecklistMap[k]) deletedChecklistMap[k] = t;
        });
      }
    };
    mergeDeletedChecklist(local.deletedChecklistItems);
    mergeDeletedChecklist(remote.deletedChecklistItems);

    // 持ち物リストの統合（削除時刻より新しい再追加を残す簡易判定のため、ローカル・リモートの和集合から削除済みのみ除外）
    const checklistSet = new Set();
    (Array.isArray(local.customChecklist) ? local.customChecklist : []).forEach((x) => {
      const s = String(x || '').trim().slice(0, 40);
      if (s && !Object.prototype.hasOwnProperty.call(deletedChecklistMap, s)) checklistSet.add(s);
    });
    (Array.isArray(remote.customChecklist) ? remote.customChecklist : []).forEach((x) => {
      const s = String(x || '').trim().slice(0, 40);
      if (s && !Object.prototype.hasOwnProperty.call(deletedChecklistMap, s)) checklistSet.add(s);
    });
    const customChecklist = Array.from(checklistSet).slice(0, 50);

    // 旅の記録の統合（idごとに新しい updatedAtMs / updatedAt を採用）
    const recordMap = new Map();
    const putRecord = (raw) => {
      const rec = normalizeRecord(raw);
      if (!rec) return;
      if (deletedRecSet.has(rec.id)) return;
      const cur = recordMap.get(rec.id);
      if (!cur) {
        recordMap.set(rec.id, rec);
        return;
      }
      const curTs = cur.updatedAtMs || (cur.updatedAt ? Date.parse(cur.updatedAt) : 0) || 0;
      const nextTs = rec.updatedAtMs || (rec.updatedAt ? Date.parse(rec.updatedAt) : 0) || 0;
      if (nextTs >= curTs) recordMap.set(rec.id, rec);
    };
    (Array.isArray(remote.tripRecords) ? remote.tripRecords : []).forEach(putRecord);
    (Array.isArray(local.tripRecords) ? local.tripRecords : []).forEach(putRecord);
    const tripRecords = Array.from(recordMap.values())
      .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0))
      .slice(0, MAX_RECORDS);

    // 実際の金額の統合（キーごとに非null優先、両方ある場合は新しい updatedAt を優先）
    const actualCosts = {};
    const localCosts = (local.actualCosts && typeof local.actualCosts === 'object') ? local.actualCosts : {};
    const remoteCosts = (remote.actualCosts && typeof remote.actualCosts === 'object') ? remote.actualCosts : {};
    const costKeys = new Set(Object.keys(localCosts).concat(Object.keys(remoteCosts)));
    const fields = ['shinkansen', 'accommodation', 'taxi', 'food'];
    const normDays = (obj, f) => {
      const raw = obj && obj.days && Array.isArray(obj.days[f]) ? obj.days[f] : null;
      if (raw) {
        return [0, 1, 2].map((i) => (typeof raw[i] === 'number' && isFinite(raw[i]) && raw[i] >= 0 ? Math.round(raw[i]) : null));
      }
      if (obj && typeof obj[f] === 'number' && isFinite(obj[f]) && obj[f] >= 0) {
        return [Math.round(obj[f]), null, null];
      }
      return [null, null, null];
    };
    const sumDays = (arr) => {
      const filled = arr.filter((v) => v != null && isFinite(v));
      return filled.length ? filled.reduce((a, b) => a + b, 0) : null;
    };
    costKeys.forEach((k) => {
      const l = localCosts[k] && typeof localCosts[k] === 'object' ? localCosts[k] : null;
      const r = remoteCosts[k] && typeof remoteCosts[k] === 'object' ? remoteCosts[k] : null;
      if (!l && !r) return;
      if (l && !r) { actualCosts[k] = Object.assign({}, l); return; }
      if (!l && r) { actualCosts[k] = Object.assign({}, r); return; }
      const lTs = Number(l.updatedAtMs) || 0;
      const rTs = Number(r.updatedAtMs) || 0;
      const primary = lTs >= rTs ? l : r;
      const secondary = lTs >= rTs ? r : l;
      const merged = { updatedAtMs: Math.max(lTs, rTs), days: {} };
      fields.forEach((f) => {
        const pd = normDays(primary, f);
        const sd = normDays(secondary, f);
        const dArr = [0, 1, 2].map((i) => (pd[i] != null ? pd[i] : sd[i]));
        merged.days[f] = dArr;
        merged[f] = sumDays(dArr);
      });
      actualCosts[k] = merged;
    });

    // 持ち物チェック状態の統合
    const checklistChecked = {};
    const localChk = (local.checklistChecked && typeof local.checklistChecked === 'object') ? local.checklistChecked : {};
    const remoteChk = (remote.checklistChecked && typeof remote.checklistChecked === 'object') ? remote.checklistChecked : {};
    const chkKeys = new Set(Object.keys(localChk).concat(Object.keys(remoteChk)));
    chkKeys.forEach((k) => {
      const l = localChk[k] && typeof localChk[k] === 'object' ? localChk[k] : {};
      const r = remoteChk[k] && typeof remoteChk[k] === 'object' ? remoteChk[k] : {};
      checklistChecked[k] = Object.assign({}, r, l);
    });

    return {
      v: FORMAT_VERSION,
      updatedAt: new Date().toISOString(),
      customChecklist,
      deletedChecklistItems: Object.keys(deletedChecklistMap).slice(0, MAX_DELETED),
      tripRecords,
      deletedRecordIds,
      actualCosts,
      checklistChecked,
    };
  }

  function compressScreenshot(dataUrl, maxDim = 1280, quality = 0.82) {
    return new Promise((resolve) => {
      if (!dataUrl || typeof dataUrl !== 'string') { resolve(null); return; }
      const img = new Image();
      img.onload = () => {
        try {
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          if (!w || !h) { resolve(dataUrl); return; }
          const scale = Math.min(1, maxDim / Math.max(w, h));
          const tw = Math.max(1, Math.round(w * scale));
          const th = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          canvas.width = tw;
          canvas.height = th;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, tw, th);
          ctx.drawImage(img, 0, 0, tw, th);
          resolve(canvas.toDataURL('image/jpeg', quality));
        } catch (e) {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  function sanitizeHash(tripHash) {
    return String(tripHash || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  }

  function sanitizeDestKey(destKey) {
    return String(destKey || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
  }

  function enqueueImgOp(fn) {
    const next = _imgOpQueue.then(fn, fn);
    _imgOpQueue = next.catch(() => {});
    return next;
  }

  function formatSyncTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  function isAuthError(err) {
    return !!err && (err.status === 401 || err.message === 'auth-required' || err.message === 'drive-scope-missing');
  }

  function isNetworkError(err) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    return !!err && (err.name === 'TypeError' || String(err.message || '').includes('Failed to fetch'));
  }

  async function signIn(localSnapshot) {
    if (!isConfigured()) {
      emitStatus({
        state: 'not-configured',
        message: 'Googleドライブ連携の初期設定がまだ完了していません。現在は端末内に自動保存しています。',
      });
      return { ok: false, reason: 'not-configured' };
    }
    emitStatus({ state: 'syncing', message: 'Googleアカウントを確認しています…' });
    try {
      const tok = await requestTokenRaw('select_account');
      if (!hasDriveScope(tok)) {
        emitStatus({
          state: 'error',
          message: 'Googleドライブの保存許可がオフになっています。許可を有効にしてもう一度お試しください。',
        });
        return { ok: false, reason: 'drive-scope-missing' };
      }
      storeToken(tok);
      const info = await fetchUserInfo(_accessToken);
      const session = {
        email: info.email || '',
        name: info.name || '',
        lastSyncAt: '',
      };
      saveSession(session);
      emitStatus({
        state: 'signed-in',
        email: session.email,
        name: session.name,
        message: 'Googleドライブに連携しました。データを同期中…',
      });
      const synced = await syncProfile(localSnapshot);
      return { ok: true, session: loadSession(), synced };
    } catch (err) {
      const reason = String((err && err.message) || 'sign-in-failed');
      emitStatus({
        state: isNetworkError(err) ? 'offline' : 'error',
        message: isNetworkError(err)
          ? '通信できないため連携できませんでした。端末内のデータはそのまま使えます。'
          : 'Googleドライブに連携できませんでした。もう一度お試しください。',
      });
      return { ok: false, reason };
    }
  }

  function signOut() {
    clearToken();
    clearSession();
    emitStatus({
      state: 'signed-out',
      email: '',
      name: '',
      lastSyncAt: '',
      message: 'Googleドライブ連携を解除しました。端末内のデータはそのまま残ります。',
    });
  }

  async function tryRestoreSession(localSnapshot) {
    const session = loadSession();
    if (!session) {
      emitStatus({
        state: isConfigured() ? 'signed-out' : 'not-configured',
        email: '',
        name: '',
        lastSyncAt: '',
        message: '',
      });
      return { ok: false, reason: 'no-session' };
    }
    if (!isConfigured()) {
      emitStatus({
        state: 'not-configured',
        email: session.email,
        name: session.name,
        lastSyncAt: session.lastSyncAt,
        message: 'Googleドライブ連携の初期設定がまだ完了していません。現在は端末内に自動保存しています。',
      });
      return { ok: false, reason: 'not-configured' };
    }
    try {
      await ensureToken(false);
      emitStatus({
        state: 'signed-in',
        email: session.email,
        name: session.name,
        lastSyncAt: session.lastSyncAt,
        message: '',
      });
      const synced = await syncProfile(localSnapshot);
      return { ok: true, synced };
    } catch (err) {
      emitStatus({
        state: isNetworkError(err) ? 'offline' : 'reauth',
        email: session.email,
        name: session.name,
        lastSyncAt: session.lastSyncAt,
        message: isNetworkError(err)
          ? 'オフラインのため端末内のデータで表示しています。'
          : '同期を続けるには「再連携」を押してください。',
      });
      return { ok: false, reason: isNetworkError(err) ? 'offline' : 'reauth' };
    }
  }

  async function syncProfile(localSnapshot) {
    if (!loadSession() && !getMock()) return { ok: false, reason: 'signed-out' };
    if (!isConfigured()) return { ok: false, reason: 'not-configured' };
    emitStatus({ state: 'syncing', message: 'Googleドライブと同期しています…' });
    try {
      await ensureToken(false);
      const rest = getRest();
      const fileMap = await findFileMap(rest);
      let remoteProfile = null;
      if (fileMap[PROFILE_FILE] && fileMap[PROFILE_FILE].id) {
        try {
          remoteProfile = await rest.readJson(fileMap[PROFILE_FILE].id);
        } catch (e) {
          remoteProfile = null;
        }
      }
      const merged = mergeProfiles(localSnapshot, remoteProfile);
      await upsertJsonFile(rest, fileMap, PROFILE_FILE, merged);
      const nowIso = merged.updatedAt;
      const session = loadSession() || { email: '', name: '' };
      session.lastSyncAt = nowIso;
      saveSession(session);
      emitStatus({
        state: 'synced',
        email: session.email,
        name: session.name,
        lastSyncAt: nowIso,
        message: `同期しました（${formatSyncTime(nowIso)}）`,
      });
      return { ok: true, merged, lastSyncAt: nowIso };
    } catch (err) {
      if (isAuthError(err)) {
        emitStatus({
          state: 'reauth',
          message: 'ログインの有効期限が切れました。「再連携」を押してください。',
        });
        return { ok: false, reason: 'auth-required' };
      }
      if (isNetworkError(err)) {
        emitStatus({
          state: 'offline',
          message: '通信できないため端末内に保存しました。',
        });
        return { ok: false, reason: 'offline' };
      }
      emitStatus({
        state: 'error',
        message: '同期中にエラーが起きました。端末内のデータはそのまま使えます。',
      });
      return { ok: false, reason: String((err && err.message) || 'sync-failed') };
    }
  }

  function saveScreenshot(slot, dataUrl, tripHash, destKey) {
    if (slot !== 'out' && slot !== 'ret') return Promise.resolve({ ok: false, reason: 'invalid-slot' });
    if (!loadSession() || !isConfigured()) return Promise.resolve({ ok: false, reason: 'signed-out' });
    return enqueueImgOp(async () => {
      try {
        await ensureToken(false);
        const compressed = await compressScreenshot(dataUrl, 1280, 0.82);
        if (!compressed) return { ok: false, reason: 'compress-failed' };
        const rest = getRest();
        const fileMap = await findFileMap(rest);
        const cleanHash = sanitizeHash(tripHash);
        const cleanDest = sanitizeDestKey(destKey);
        if (cleanHash) {
          await upsertImageFile(rest, fileMap, TRIP_IMG_PREFIX + cleanHash + '_' + slot + '.jpg', compressed);
        }
        if (cleanDest) {
          await upsertImageFile(rest, fileMap, DEST_IMG_PREFIX + cleanDest + '_' + slot + '.jpg', compressed);
        } else {
          await upsertImageFile(rest, fileMap, DRAFT_PREFIX + slot + '.jpg', compressed);
        }
        return { ok: true, dataUrl: compressed };
      } catch (err) {
        if (isAuthError(err)) {
          emitStatus({ state: 'reauth', message: 'ログインの有効期限が切れました。「再連携」を押してください。' });
        }
        return { ok: false, reason: String((err && err.message) || 'upload-failed') };
      }
    });
  }

  async function loadScreenshots(tripHash, fallbackToDraft = false, destKey = '') {
    if (!loadSession() || !isConfigured()) return { ok: false, out: null, ret: null };
    try {
      await ensureToken(false);
      const rest = getRest();
      const fileMap = await findFileMap(rest);
      const cleanHash = sanitizeHash(tripHash);
      const cleanDest = sanitizeDestKey(destKey);
      const result = { ok: true, out: null, ret: null };

      for (const slot of ['out', 'ret']) {
        let entry = cleanHash ? fileMap[TRIP_IMG_PREFIX + cleanHash + '_' + slot + '.jpg'] : null;
        if (!entry && cleanDest) {
          entry = fileMap[DEST_IMG_PREFIX + cleanDest + '_' + slot + '.jpg'];
        }
        if (!entry && fallbackToDraft && !cleanDest) {
          entry = fileMap[DRAFT_PREFIX + slot + '.jpg'];
        }
        if (entry && entry.id) {
          result[slot] = await rest.readDataUrl(entry.id);
        }
      }
      return result;
    } catch (err) {
      if (isAuthError(err)) {
        emitStatus({ state: 'reauth', message: 'ログインの有効期限が切れました。「再連携」を押してください。' });
      }
      return { ok: false, out: null, ret: null, reason: String((err && err.message) || 'load-failed') };
    }
  }

  function deleteScreenshot(slot, tripHash, destKey) {
    if (slot !== 'out' && slot !== 'ret') return Promise.resolve({ ok: false });
    if (!loadSession() || !isConfigured()) return Promise.resolve({ ok: false });
    return enqueueImgOp(async () => {
      try {
        await ensureToken(false);
        const rest = getRest();
        const fileMap = await findFileMap(rest);
        const cleanHash = sanitizeHash(tripHash);
        const cleanDest = sanitizeDestKey(destKey);
        if (cleanHash) {
          await removeFileByName(rest, fileMap, TRIP_IMG_PREFIX + cleanHash + '_' + slot + '.jpg');
        }
        if (cleanDest) {
          await removeFileByName(rest, fileMap, DEST_IMG_PREFIX + cleanDest + '_' + slot + '.jpg');
        } else {
          await removeFileByName(rest, fileMap, DRAFT_PREFIX + slot + '.jpg');
        }
        return { ok: true };
      } catch (err) {
        return { ok: false };
      }
    });
  }

  root.KoharuDriveSync = {
    SCOPE,
    SESSION_KEY,
    PROFILE_FILE,
    isConfigured,
    getSession: loadSession,
    isSignedIn: () => Boolean(loadSession()),
    hasActiveToken: () => Boolean(_accessToken && Date.now() < _tokenExpiresAt - TOKEN_MARGIN_MS),
    getStatus: () => Object.assign({}, _status),
    onStatusChange,
    preload,
    signIn,
    signOut,
    tryRestoreSession,
    syncProfile,
    mergeProfiles,
    compressScreenshot,
    saveScreenshot,
    loadScreenshots,
    deleteScreenshot,
    formatSyncTime,
  };
})(window);
