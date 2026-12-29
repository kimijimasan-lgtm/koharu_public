const STORAGE_KEY = 'koharu_saved_inputs';

const App = {
  state: {
    currentStep: 'input',
    inputs: {
      // 公開版：departure（自宅住所）は削除済み
      station1: '',
      station2: '',
      useStation: '1',
      destination: '',
      departureTime: '10:00',
      departureDate: '',
      returnTime: '19:00',
      luggagePattern: 'A',
    },
    selectedHotel: null,
    // 比較カードで利用者が選んだ出発空港。{ station, dest, index } の形で持ち、
    // 出発駅か目的地が変わったら（＝候補の顔ぶれが変わったら）無視して既定に戻す
    selectedDepartureAirport: null,
    itineraries: [],
    confirmedPlan: null,
    // 実ダイヤから選ばれた便のパターン名（'朝便' 等）。実ダイヤ未整備の区間では null のまま
    trainChoice: { outbound: null, inbound: null },
    customTimes: {}, // e.g. { day1Start: "08:58", day1End: "14:21" }
    // findScheduleOptions() の結果キャッシュ。送信ボタンの活性判定に使う
    scheduleOptions: { outbound: null, inbound: null },
    // スマホ当日しおりの戻り導線状態
    openedInMobileDayMode: false,
    isMobileDayView: false,
    returnToMobileDay: false,
    historyReturnStep: 'input',
    historyReturnMobileDay: false,
  },

  init() {
    this.cleanupLocalStaleServiceWorkers();
    this.bindNoSelectGuard();
    this.bindEvents();
    this.loadSavedInputs();
    this.updateStationChoiceLabels();
    this.refreshTrainChoices();
    this.showStep('input');
    this.bindShareLinkButtons();
    this.bindDriveSyncUI();
    this.initDriveAndRestore();
  },

  cleanupLocalStaleServiceWorkers() {
    try {
      const host = window.location.hostname;
      if (host !== '127.0.0.1' && host !== 'localhost') return;
      if ('serviceWorker' in navigator && typeof navigator.serviceWorker.getRegistrations === 'function') {
        navigator.serviceWorker.getRegistrations()
          .then((regs) => regs.forEach((r) => { r.unregister().catch(() => {}); }))
          .catch(() => {});
      }
      if ('caches' in window && typeof window.caches.keys === 'function') {
        window.caches.keys()
          .then((keys) => keys.forEach((k) => { window.caches.delete(k).catch(() => {}); }))
          .catch(() => {});
      }
    } catch (e) {}
  },

  async initDriveAndRestore() {
    try {
      await this.initDriveSyncOnLoad();
    } catch (e) {}
    try {
      await this.restoreFromShareLink();
    } catch (e) {
      console.error('共有リンクの復元に失敗:', e);
    }
  },

  bindNoSelectGuard() {
    if (this._noSelectBound) return;
    this._noSelectBound = true;
    document.addEventListener('selectstart', (e) => {
      const t = e.target;
      if (!t || !t.tagName) return;
      const tag = t.tagName.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable) return;
      e.preventDefault();
    });
  },

  bindEvents() {
    document.getElementById('form-input').addEventListener('submit', (e) => {
      e.preventDefault();
      this.collectInputs();
      this.saveInputsToStorage();
      if (this.generateHotelCandidates()) {
        this.showStep('hotels');
      }
    });

    this.bindPrintButton();
    this.bindMobileItineraryOrder();
    this.bindHowtoModalEvents();
    this.bindTicketGuideModalEvents();
    
    // Screenshot upload handling
    const screenshotInput = document.getElementById('route-screenshot-upload');
    if (screenshotInput) {
      screenshotInput.addEventListener('change', (e) => {
        const previewContainer = document.getElementById('route-screenshots-preview');
        const files = Array.from(e.target.files);
        
        files.forEach(file => {
          if (!file.type.startsWith('image/')) return;
          
          const reader = new FileReader();
          reader.onload = (e) => {
            const imgEl = document.createElement('img');
            imgEl.src = e.target.result;
            imgEl.style.maxWidth = '100%';
            imgEl.style.maxHeight = '500px'; // Restrict height for reasonable printing
            imgEl.style.objectFit = 'contain';
            imgEl.style.borderRadius = '8px';
            imgEl.style.border = '1px solid #ddd';
            imgEl.style.boxShadow = '0 2px 4px rgba(0,0,0,0.1)';
            
            const wrapper = document.createElement('div');
            wrapper.style.position = 'relative';
            wrapper.style.display = 'inline-block';
            
            const deleteBtn = document.createElement('button');
            deleteBtn.innerHTML = '×';
            deleteBtn.style.position = 'absolute';
            deleteBtn.style.top = '-8px';
            deleteBtn.style.right = '-8px';
            deleteBtn.style.background = '#ff4444';
            deleteBtn.style.color = 'white';
            deleteBtn.style.border = 'none';
            deleteBtn.style.borderRadius = '50%';
            deleteBtn.style.width = '24px';
            deleteBtn.style.height = '24px';
            deleteBtn.style.cursor = 'pointer';
            deleteBtn.style.fontSize = '14px';
            deleteBtn.style.lineHeight = '1';
            deleteBtn.classList.add('no-print');
            deleteBtn.onclick = () => wrapper.remove();
            
            wrapper.appendChild(imgEl);
            wrapper.appendChild(deleteBtn);
            previewContainer.appendChild(wrapper);
          };
          reader.readAsDataURL(file);
        });
        
        // Reset input so the same file can be selected again if needed
        screenshotInput.value = '';
      });
    }

    document.getElementById('btn-back-hotels').addEventListener('click', () => this.showStep('input'));
    document.getElementById('btn-back-yahoo').addEventListener('click', () => this.showStep('hotels'));
    document.getElementById('btn-back-to-yahoo-from-confirmed').addEventListener('click', () => {
      if (this.state.isMobileDayView) {
        this.state.returnToMobileDay = true;
        this.pushMobileSubHistory();
      }
      this.showStep('yahoo-data');
    });
    document.getElementById('btn-generate-final').addEventListener('click', () => this.generateFinalItinerary());
    document.getElementById('btn-return-mobile-shiori')?.addEventListener('click', () => this.returnToMobileDayShiori());
    document.getElementById('btn-mds-open-history')?.addEventListener('click', () => this.openHistoryPage('confirmed'));
    document.getElementById('btn-mds-top')?.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    document.getElementById('btn-home-fab')?.addEventListener('click', () => {
      if (this.state.currentStep === 'input') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      this.showStep('input');
    });
    if (!this._mobilePopstateBound) {
      this._mobilePopstateBound = true;
      window.addEventListener('popstate', () => {
        if ((this.state.openedInMobileDayMode || this.state.returnToMobileDay)
          && this.state.finalShioriData
          && !(this.state.currentStep === 'confirmed' && this.state.isMobileDayView)) {
          this._inMobileSubHistory = false;
          this.returnToMobileDayShiori(true);
        }
      });
    }

    // 時刻を入力し直したら、未入力エラーの表示と赤枠・OCRステータスをその場で解除する
    ['hakodate-arrival-time', 'hakodate-departure-time'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        if (el.value.trim()) el.classList.remove('input-missing');
        if (this.validateYahooData().ok) this.clearYahooDataError();
        this.setOcrTimeStatus(id === 'hakodate-arrival-time' ? 1 : 3, '', '');
      });
    });

    const btnBack = document.getElementById('btn-back-to-input');
    if (btnBack) {
      btnBack.addEventListener('click', () => this.showStep('input'));
    }

    document.getElementById('btn-top').addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    document.getElementById('btn-new-trip').addEventListener('click', () => {
      if (this.state.openedInMobileDayMode || this.state.isMobileDayView) {
        if (!window.confirm('今の当日しおりを閉じて、新しい旅の入力画面へ移動しますか？')) return;
      }
      this.state.openedInMobileDayMode = false;
      this.state.returnToMobileDay = false;
      this.state.isMobileDayView = false;
      this._inMobileSubHistory = false;
      this.resetState();
      this.showStep('input');
    });
    document.getElementById('btn-day-view-toggle')?.addEventListener('click', () => {
      this.toggleMobileDayView();
    });
    document.getElementById('btn-export-mobile-shiori')?.addEventListener('click', () => {
      this.exportMobileShioriHtml();
    });
    document.getElementById('btn-open-history')?.addEventListener('click', () => {
      this.openHistoryPage('input');
    });
    document.getElementById('btn-open-history-from-confirmed')?.addEventListener('click', () => {
      this.openHistoryPage('confirmed');
    });
    document.getElementById('btn-back-from-history-top')?.addEventListener('click', () => {
      this.returnFromHistory();
    });
    document.getElementById('btn-back-from-history')?.addEventListener('click', () => {
      this.returnFromHistory();
    });

    document.getElementById('destination').addEventListener('change', () => {
      this.clearScreenshotSlotsUI();
      this.state.selectedHotel = null;
      this.state.lastChecklistKey = '';
      this.saveInputsToStorage();
      this.updateDestinationInfo();
      this.refreshTrainChoices();
    });

    document.querySelectorAll('input[name="luggage"]').forEach((radio) => {
      radio.addEventListener('change', () => this.updateLuggageDescription());
    });

    // 出発地・時刻が変わると使える実ダイヤが変わるため、そのつど選択肢を組み直す
    ['departure-time', 'return-time'].forEach((id) => {
      document.getElementById(id).addEventListener('change', () => {
        this.saveInputsToStorage();
        this.refreshTrainChoices();
      });
    });

    // 公開版：departure（自宅住所）欄は削除済みのためイベントなし
    document.getElementById('user-prefecture')?.addEventListener('change', () => {
      this.populateStationsForPrefecture();
      this.saveInputsToStorage();
      this.updateDestinationInfo();
      this.refreshTrainChoices();
    });
    
    document.getElementById('top-station-select')?.addEventListener('change', () => {
      this.saveInputsToStorage();
      this.updateDestinationInfo();
      this.refreshTrainChoices();
    });

    // 比較カードの「この空港で見る」。カードは updateDestinationInfo() で
    // 毎回作り直されるため、ボタン個別ではなく親要素への委譲で受ける
    document.getElementById('destination-info')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.airport-choice-btn, .airport-alt-pick');
      if (!btn) return;
      this.state.selectedDepartureAirport = {
        station: this.getSelectedStationName(),
        dest: btn.dataset.dest || '',
        index: Number(btn.dataset.airportIndex),
      };
      this.updateDestinationInfo();
    });
  },

  updateStationChoiceLabels() {
    // Deprecated
  },

  populateStationsForPrefecture() {
    const prefSelect = document.getElementById('user-prefecture');
    const stationSelect = document.getElementById('top-station-select');
    if (!prefSelect || !stationSelect) return;
    
    const pref = prefSelect.value;
    const stations = PREFECTURE_STATIONS[pref] || [];
    
    // Preserve current selection if possible
    const currentVal = stationSelect.value;
    
    stationSelect.innerHTML = '';
    if (stations.length === 0) {
      stationSelect.innerHTML = '<option value="" disabled selected>未登録</option><option value="" disabled>↓お住まいの都道府県を画面下部で登録してください</option>';
    } else {
      stations.forEach(st => {
        const opt = document.createElement('option');
        opt.value = st;
        opt.textContent = st + '駅';
        stationSelect.appendChild(opt);
      });
      if (stations.includes(currentVal)) {
        stationSelect.value = currentVal;
      } else {
        stationSelect.selectedIndex = 0;
      }
    }
  },

  // 「旅の条件」フォームの現在値を、state を書き換えずに読み出す
  snapshotInputs() {
    return {
      userPrefecture: document.getElementById('user-prefecture')?.value,
      topStation: document.getElementById('top-station-select')?.value,
      destination: document.getElementById('destination').value,
      departureTime: document.getElementById('departure-time').value,
      departureDate: document.getElementById('departure-date').value,
      returnTime: document.getElementById('return-time').value,
      luggagePattern: document.querySelector('input[name="luggage"]:checked')?.value || 'A',
      trainChoice: { ...this.state.trainChoice },
    };
  },

  saveInputsToStorage() {
    const data = this.snapshotInputs();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (e) {}
  },

  // ============================================================
  // 開発者確認用：行程データをURLで引き継ぐ（暫定機能）
  // ============================================================
  // 認証・決済・サーバー保存は使わない。入力内容だけをJSON→圧縮→URLの
  // ?data= に埋め込む。ヤフー乗換案内のスクショ画像は数MBあり、URLに
  // 入れると長大になるため対象外（開いた先で貼り直してもらう）

  // 共有リンクのデータ形式のバージョン。形式を変えたら上げる
  SHARE_LINK_VERSION: 1,
  // これより長い ?data= は不正・想定外として読み込まない
  SHARE_LINK_MAX_LENGTH: 20000,
  // ローカル起動時（127.0.0.1等）にスマホから開けるよう自動切替する公開URL
  PUBLIC_SHARE_BASE_URL: 'https://kimijimasan-lgtm.github.io/koharu_public/',

  isLocalOrigin() {
    const proto = window.location.protocol;
    const host = window.location.hostname;
    return proto === 'file:' || host === '127.0.0.1' || host === 'localhost';
  },

  // 現在の入力内容から共有URLを作る。作れない場合は Error を投げる
  buildShareUrl() {
    if (typeof LZString === 'undefined') {
      throw new Error('圧縮ライブラリ(lz-string)が読み込めていません');
    }
    const hotel = this.state.selectedHotel;
    if (!hotel) throw new Error('宿がまだ選択されていません');

    const payload = {
      v: this.SHARE_LINK_VERSION,
      inputs: this.snapshotInputs(),
      airport: this.state.selectedDepartureAirport || null,
      // 候補の宿はIDだけ持てばよい。自分で指定した宿だけ中身を持つ
      hotel: hotel.id === 'custom'
        ? { id: 'custom', name: hotel.name, taxi: hotel.taxiFromCityStation, url: hotel.customUrl || null }
        : { id: hotel.id },
      arrival: document.getElementById('hakodate-arrival-time')?.value || '',
      departure: document.getElementById('hakodate-departure-time')?.value || '',
    };
    const packed = LZString.compressToEncodedURIComponent(JSON.stringify(payload));
    const base = this.isLocalOrigin()
      ? this.PUBLIC_SHARE_BASE_URL
      : window.location.href.split('#')[0].split('?')[0];
    return `${base}?data=${packed}&mode=day`;
  },

  // ?data= の中身を取り出して検証する。不正なら null（例外は投げない）
  parseShareData(packed) {
    try {
      if (!packed || packed.length > this.SHARE_LINK_MAX_LENGTH) return null;
      if (typeof LZString === 'undefined') return null;
      const json = LZString.decompressFromEncodedURIComponent(packed);
      if (!json) return null;
      const p = JSON.parse(json);
      if (!p || p.v !== this.SHARE_LINK_VERSION || !p.inputs || typeof p.inputs !== 'object') return null;

      const str = (v, max = 60) => (typeof v === 'string' ? v.slice(0, max) : '');
      const time = (v) => (typeof v === 'string' && /^\d{2}:\d{2}$/.test(v) ? v : '');
      const date = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
      const tc = p.inputs.trainChoice || {};
      const choice = (v) => (typeof v === 'string' ? v.slice(0, 40) : null);

      const inputs = {
        userPrefecture: str(p.inputs.userPrefecture),
        topStation: str(p.inputs.topStation),
        destination: str(p.inputs.destination),
        departureTime: time(p.inputs.departureTime),
        departureDate: date(p.inputs.departureDate),
        returnTime: time(p.inputs.returnTime),
        luggagePattern: str(p.inputs.luggagePattern, 4) || 'A',
        trainChoice: { outbound: choice(tc.outbound), inbound: choice(tc.inbound) },
      };
      if (!this.resolveDestination(inputs.destination)) return null;

      const ap = p.airport;
      const airport = ap && typeof ap === 'object' && Number.isInteger(ap.index)
        ? { station: str(ap.station), dest: str(ap.dest), index: ap.index }
        : null;

      const h = p.hotel && typeof p.hotel === 'object' ? p.hotel : {};
      // 宿名・URLは画面のHTMLに埋め込まれるため、タグや引用符になる文字は除く
      const plain = (v, max) => str(v, max).replace(/[<>"'&`]/g, '');
      const url = typeof h.url === 'string' && /^https?:\/\/[^\s<>"'`]+$/.test(h.url) ? h.url.slice(0, 500) : null;
      const hotel = h.id === 'custom'
        ? { id: 'custom', name: plain(h.name, 60), taxi: Math.min(Math.max(parseInt(h.taxi, 10) || 0, 0), 120), url }
        : { id: str(String(h.id ?? ''), 60) };

      return { inputs, airport, hotel, arrival: time(p.arrival), departure: time(p.departure) };
    } catch (e) {
      return null;
    }
  },

  // 復元した宿情報から selectedHotel を作る。見つからなければ null
  resolveSharedHotel(destKey, h) {
    if (h.id === 'custom') {
      if (!h.name || h.taxi < 1) return null;
      return {
        id: 'custom',
        name: h.name,
        type: 'ユーザー指定',
        features: h.url ? [`<a href="${h.url}" target="_blank" rel="noopener" style="color:#2980b9;">ホテル詳細ページ</a>`] : [],
        taxiFromCityStation: h.taxi,
        area: 'ユーザー指定',
        pricePerNight: 0,
        dinnerIncluded: false,
        breakfastIncluded: false,
        customUrl: h.url || null,
      };
    }
    return (DESTINATIONS[destKey].hotels || []).find((x) => String(x.id) === h.id) || null;
  },

  // ?data= 付きで開かれたら、同じ行程を復元して確定画面まで進める
  async restoreFromShareLink() {
    let packed = null;
    try {
      packed = new URLSearchParams(window.location.search).get('data');
    } catch (e) {}
    if (!packed) return;

    const data = this.parseShareData(packed);
    if (!data) {
      this.showRestoreNotice('共有リンクの|データを読み込めませんでした。|リンクが途中で|切れていないか|確認してください。', true);
      return;
    }

    this.state.selectedDepartureAirport = data.airport;
    this.applyInputsToForm(data.inputs);

    const destKey = this.resolveDestination(data.inputs.destination);
    const arrEl = document.getElementById('hakodate-arrival-time');
    const depEl = document.getElementById('hakodate-departure-time');
    if (arrEl) arrEl.value = data.arrival;
    if (depEl) depEl.value = data.departure;

    const hotel = this.resolveSharedHotel(destKey, data.hotel);
    if (!hotel) {
      // 宿が今のデータに無い場合は、宿選びからやり直してもらう
      if (this.generateHotelCandidates()) this.showStep('hotels');
      this.showRestoreNotice('宿の情報を|復元できませんでした。|宿を選び直してください。', true);
      return;
    }
    this.state.selectedHotel = hotel;

    if (data.arrival && data.departure) {
      let driveLoadedImages = false;
      const tripHash = this.extractTripHash(this.buildActualCostKey(hotel, DESTINATIONS[destKey]));
      let loadedOut = false;
      let loadedRet = false;
      if (window.KoharuDriveSync && KoharuDriveSync.isSignedIn() && (typeof KoharuDriveSync.hasActiveToken !== 'function' || KoharuDriveSync.hasActiveToken())) {
        try {
          const imgs = await KoharuDriveSync.loadScreenshots(tripHash, false, destKey);
          if (imgs && imgs.ok && (imgs.out || imgs.ret)) {
            if (imgs.out) {
              this.applySlotImageDataUrl(1, imgs.out);
              await this.saveLocalScreenshotCache('out', imgs.out, tripHash, destKey);
              loadedOut = true;
            }
            if (imgs.ret) {
              this.applySlotImageDataUrl(3, imgs.ret);
              await this.saveLocalScreenshotCache('ret', imgs.ret, tripHash, destKey);
              loadedRet = true;
            }
            driveLoadedImages = true;
          }
        } catch (e) {}
      }
      if (!loadedOut) {
        const cachedOut = this.loadLocalScreenshotCache('out', tripHash, destKey);
        if (cachedOut) this.applySlotImageDataUrl(1, cachedOut);
      }
      if (!loadedRet) {
        const cachedRet = this.loadLocalScreenshotCache('ret', tripHash, destKey);
        if (cachedRet) this.applySlotImageDataUrl(3, cachedRet);
      }
      await this.generateFinalItinerary();
      let mode = null;
      try { mode = new URLSearchParams(window.location.search).get('mode'); } catch (e) {}
      if (mode === 'day') {
        this.state.openedInMobileDayMode = true;
        this.state.returnToMobileDay = false;
        this._inMobileSubHistory = false;
        try {
          window.history.replaceState({ koharuMobileDay: true }, '', window.location.href);
        } catch (e) {}
        this.setMobileDayView(true);
        this.switchMobileDayTab('day1');
        // 当日用しおりは最上部からすぐ予定を見せるため、正常復元時のバナーは出さない
        const noticeEl = document.getElementById('restore-notice');
        if (noticeEl) noticeEl.hidden = true;
      } else {
        this.showRestoreNotice(driveLoadedImages
          ? 'リンクから|行程を復元し、|Googleドライブから|スクショも読み込みました。'
          : 'リンクから|行程を復元しました。|Googleドライブ連携で|スクショも自動で|共有できます。');
      }
    } else {
      // 時刻が未入力のリンクは、確定できないのでヤフーデータ入力画面で止める
      this.showStep('yahoo-data');
    }
  },

  // '|' 区切りの文言を、文節ごとに折り返さない <span class="ph"> に変換する。
  // 日本語は文字単位で改行されるため、文節の途中で切れたり1〜2文字だけの
  // 最終行（孤立行）ができたりするのを防ぐ。入力はコード内の固定文言のみ
  phrasesHtml(text) {
    return text.split('|').map((t) => `<span class="ph">${t}</span>`).join('');
  },

  // 復元結果のお知らせを、いま表示中の画面の上部に出す
  showRestoreNotice(message, isError = false) {
    const box = document.getElementById('restore-notice');
    if (!box) return;
    box.innerHTML = this.phrasesHtml(message);
    box.classList.toggle('restore-notice-error', isError);
    box.hidden = false;
  },

  // 「スマホ用QRコードを表示」ボタン群の動作（ヤフー入力画面・確定画面の両方に置く）
  bindShareLinkButtons() {
    document.querySelectorAll('.dev-link-box').forEach((box) => {
      const openBtn = box.querySelector('.btn-dev-link');
      const panel = box.querySelector('.dev-link-panel');
      const qrBox = box.querySelector('.dev-link-qr');
      const errBox = box.querySelector('.dev-link-error');
      if (!openBtn || !panel) return;

      openBtn.addEventListener('click', () => {
        if (!panel.hidden) {
          panel.hidden = true;
          return;
        }
        let url;
        try {
          url = this.buildShareUrl();
        } catch (e) {
          panel.hidden = false;
          if (qrBox) qrBox.innerHTML = '';
          if (errBox) {
            errBox.textContent = `QRコードを作れませんでした：${e.message}`;
            errBox.hidden = false;
          }
          return;
        }
        panel.hidden = false;
        if (errBox) {
          errBox.textContent = '';
          errBox.hidden = true;
        }
        if (qrBox) {
          qrBox.innerHTML = '';
          if (typeof QRCode !== 'undefined') {
            try {
              new QRCode(qrBox, {
                text: url,
                width: 220,
                height: 220,
                correctLevel: QRCode.CorrectLevel.L,
              });
            } catch (err) {
              if (errBox) {
                errBox.textContent = 'QRコードの作成に失敗しました。';
                errBox.hidden = false;
              }
            }
          } else if (errBox) {
            errBox.textContent = 'QRライブラリが読み込めませんでした。';
            errBox.hidden = false;
          }
        }
      });
    });
  },

  loadSavedInputs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      this.applyInputsToForm(data);
    } catch (e) {}
  },

  // 保存済み/QR経由の入力データをフォームDOMとstate.inputsの両方に反映する
  applyInputsToForm(data) {
    if (!data) return;
    if (data.userPrefecture != null) {
      const prefEl = document.getElementById('user-prefecture');
      if (prefEl) prefEl.value = data.userPrefecture;
      this.populateStationsForPrefecture();
    }
    if (data.topStation != null) {
      const topSelect = document.getElementById('top-station-select');
      if (topSelect && [...topSelect.options].some(o => o.value === data.topStation)) {
        topSelect.value = data.topStation;
      }
    }
    if (data.destination != null) {
      document.getElementById('destination').value = data.destination;
    }
    if (data.departureTime) {
      document.getElementById('departure-time').value = data.departureTime;
    }
    if (data.departureDate != null) {
      document.getElementById('departure-date').value = data.departureDate;
    }
    if (data.returnTime) {
      document.getElementById('return-time').value = data.returnTime;
    }
    if (data.luggagePattern) {
      const radio = document.querySelector(`input[name="luggage"][value="${data.luggagePattern}"]`);
      if (radio) radio.checked = true;
    }
    if (data.luggagePattern) {
      const radio = document.querySelector(`input[name="luggage"][value="${data.luggagePattern}"]`);
      if (radio) radio.checked = true;
    }

    // trainChoice はフォーム項目ではないので state.inputs には混ぜない
    const { trainChoice, ...formInputs } = data;
    this.state.inputs = { ...this.state.inputs, ...formInputs };
    if (trainChoice) {
      this.state.trainChoice = { outbound: trainChoice.outbound || null, inbound: trainChoice.inbound || null };
    }

    this.updateStationChoiceLabels();
    this.updateLuggageDescription();
    this.updateDestinationInfo();
    // 復元した時刻・区間に対して選択肢を組み直す（選択済みの便が今も有効なら維持される）
    this.refreshTrainChoices();
    
  },

  showStep(step) {
    this.state.currentStep = step;
    document.querySelectorAll('.step').forEach((el) => el.classList.remove('active'));
    document.getElementById(`step-${step}`).classList.add('active');
    if (step === 'yahoo-data') {
      this.updateYahooDataLabels();
      if (window.KoharuDriveSync && KoharuDriveSync.isSignedIn()) {
        const p1 = document.getElementById('preview-1');
        const p3 = document.getElementById('preview-3');
        const hasAny = (p1 && p1.style.display !== 'none' && p1.src) || (p3 && p3.style.display !== 'none' && p3.src);
        if (!hasAny) this.loadDriveScreenshotsIntoSlots(false, true);
      }
    }
    if (step === 'input') this.renderPreviousTripSuggestion();
    this.updateMobileReturnUI();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  // 「ヤフー乗換データの連携」画面の駅名表示を、選択中のエリアに合わせて更新する。
  // 元テンプレートが函館固定だった名残の要素(id="yahoo-data-*")をエリア名/駅名で上書きする。
  updateYahooDataLabels() {
    const destKey = this.resolveDestination(this.state.inputs.destination);
    const dest = destKey ? DESTINATIONS[destKey] : null;
    if (!dest) return;
    const stationName = dest.cityStation || dest.station;
    document.querySelectorAll('#yahoo-data-station-name-1, #yahoo-data-station-name-2, #yahoo-data-station-name-3').forEach((el) => {
      el.textContent = stationName;
    });
    const destNameEl = document.getElementById('yahoo-data-dest-name');
    if (destNameEl) destNameEl.textContent = dest.name;
  },

  // 「ヤフー乗換データの連携」画面の入力チェック。
  // 到着/出発時刻は行程の起点そのものなので必須。未入力を既定値で補うと、
  // 利用者が調べていない架空の時刻が「しおり」に印刷されてしまう。
  // スクショ画像は裏取り用の添付であり、無くても行程は組めるため必須にはしない。
  validateYahooData() {
    const arrEl = document.getElementById('hakodate-arrival-time');
    const depEl = document.getElementById('hakodate-departure-time');
    const arrival = arrEl ? arrEl.value.trim() : '';
    const departure = depEl ? depEl.value.trim() : '';

    const destKey = this.resolveDestination(this.state.inputs.destination);
    const dest = destKey ? DESTINATIONS[destKey] : null;
    const stationName = dest ? (dest.cityStation || dest.station) : '目的地の駅';

    const messages = [];
    if (!arrival) {
      messages.push(`ヤフー乗換データ（行き）が未入力のため、行きの交通ルートを表示できません。乗換案内アプリで調べた「${stationName}への到着時刻」を入力してください。`);
    }
    if (!departure) {
      messages.push(`ヤフー乗換データ（帰り）が未入力のため、帰りの交通ルートを表示できません。乗換案内アプリで調べた「${stationName}からの出発時刻」を入力してください。`);
    }

    return { ok: messages.length === 0, messages, arrival, departure };
  },

  showYahooDataError(messages) {
    const box = document.getElementById('yahoo-data-error');
    if (!box) return;
    box.innerHTML = `
      <p class="yahoo-data-error-title">⚠️ 入力が足りないため「しおり」を作成できません</p>
      <ul>${messages.map(m => `<li>${m}</li>`).join('')}</ul>
      <p class="yahoo-data-error-note">アプリが架空の時刻を補うと、実際の時刻表と見分けがつかなくなるため、推測での自動生成は行いません。</p>
    `;
    box.hidden = false;

    // 未入力の欄を赤枠にして、どこを直せばよいか一目で分かるようにする
    ['hakodate-arrival-time', 'hakodate-departure-time'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('input-missing', !el.value.trim());
    });

    const firstEmpty = ['hakodate-arrival-time', 'hakodate-departure-time']
      .map((id) => document.getElementById(id))
      .find((el) => el && !el.value.trim());
    if (firstEmpty) firstEmpty.focus({ preventScroll: true });
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  clearYahooDataError() {
    const box = document.getElementById('yahoo-data-error');
    if (box) {
      box.hidden = true;
      box.innerHTML = '';
    }
    ['hakodate-arrival-time', 'hakodate-departure-time'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.remove('input-missing');
    });
  },

  collectInputs() {
    this.state.inputs = {
      userPrefecture: document.getElementById('user-prefecture')?.value,
      topStation: document.getElementById('top-station-select')?.value,
      destination: document.getElementById('destination').value,
      departureTime: document.getElementById('departure-time').value,
      departureDate: document.getElementById('departure-date').value,
      returnTime: document.getElementById('return-time').value,
      luggagePattern: document.querySelector('input[name="luggage"]:checked')?.value || 'A',
    };
  },

  resolveDestination(text) {
    if (!text) return null;
    for (const [key, dest] of Object.entries(DESTINATIONS)) {
      if (text.includes(dest.name) || text.includes(key)) return key;
    }
    return null;
  },

  // 現在選択中の新幹線駅名を返す（公開版：departure欄がないためstation-1/2を参照）
  getSelectedStationName() {
    return document.getElementById('top-station-select')?.value || '';
  },

  updateDestinationInfo() {
    const infoEl = document.getElementById('destination-info');
    const text = document.getElementById('destination').value;
    const destKey = this.resolveDestination(text);
    const subtitleEl = document.getElementById('top-subtitle');
    
    if (!destKey) {
      infoEl.innerHTML = '';
      if (subtitleEl) subtitleEl.innerHTML = '旅行先エリアを選択してください。';
      return;
    }
    const dest = DESTINATIONS[destKey];

    // Check if the route is valid and under 5 hours
    const station = this.getSelectedStationName();
    const pickedForCheck = this.state.selectedDepartureAirport;
    const airportIdxForCheck =
      pickedForCheck && pickedForCheck.station === station && pickedForCheck.dest === dest.name
        ? pickedForCheck.index
        : null;
    if (station && station.includes('駅')) {
        const routeInfo = compareTransportRoutes(station, dest.name, this.state.inputs.departureTime || '10:00', this.state.inputs.departureDate || null, airportIdxForCheck);
        const recommendedRoute = routeInfo[routeInfo.recommended];
        const hasOtherWithin5h = routeInfo.flight && (routeInfo.flight.airportCandidates || []).some((c, i) => {
          const alt = generateFlightTimeline(station, dest.name, this.state.inputs.departureTime || '10:00', i);
          return alt && alt.time != null && !alt.hasUnverifiedFlightLeg && alt.time <= 300;
        });
        if (recommendedRoute && recommendedRoute.time != null && recommendedRoute.time > 300 && !hasOtherWithin5h) {
            const formatHours = (mins) => {
                const h = Math.floor(mins / 60);
                const m = mins % 60;
                return m === 0 ? h + '時間' : h + '時間' + m + '分';
            };
            const sTime = routeInfo.shinkansen && routeInfo.shinkansen.time != null ? '新幹線は約' + formatHours(routeInfo.shinkansen.time) : '';
            const fTime = routeInfo.flight && routeInfo.flight.time != null ? '飛行機は約' + formatHours(routeInfo.flight.time) : '';
            const joinT = sTime && fTime ? '、' : '';
            alert('ご指定のルートは ' + sTime + joinT + fTime + ' かかるため、片道5時間（300分）を超えてしまいます。\n「疲れない旅」の基準を満たさないため、出発地または目的地を変更してください。');
            return false;
        }
    }
    if (subtitleEl) subtitleEl.innerHTML = `${dest.area}・片道５時間以内で到着。<br>２泊３日の疲れない旅を設計します。`;
    const stationName = this.getSelectedStationName();

    let transportHtml = '';
    if (stationName && dest.name) {
      const departTimeStr = document.getElementById('departure-time').value || '10:00';
      const departDateStr = document.getElementById('departure-date')?.value || null;
      // 利用者が「この空港で見る」で選んだ候補があれば、それで飛行機ルートを組む。
      // ただし出発駅・目的地が変わると候補の顔ぶれ自体が変わり、同じ番号が
      // まったく別の空港を指してしまうため、その場合は選択を捨てて既定に戻す
      const picked = this.state.selectedDepartureAirport;
      const airportIndex =
        picked && picked.station === stationName && picked.dest === dest.name ? picked.index : null;
      const comparison = compareTransportRoutes(stationName, dest.name, departTimeStr, departDateStr, airportIndex);
      // Save recommended transport mode for reuse in hotel step
      this.state.recommendedTransport = comparison.recommended;
      
      const formatTime = (mins) => {
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return h > 0 ? `${h}時間${m > 0 ? m + '分' : ''}` : `${m}分`;
      };

      const renderTimeline = (timeline) => {
        return timeline.map(item => {
          if (item.type === 'node') {
            return `<div class="timeline-node"><span class="tl-time">${item.time}</span> <span class="tl-text">${item.text}</span></div>`;
          } else {
            // 区間ごとの確定/概算/目安をバッジで示す
            return `<div class="timeline-edge">${item.text}${this.renderReliabilityBadge(item.reliability)}${this.renderReliabilityCaveat(item.reliability)}</div>`;
          }
        }).join('');
      };

      const shin = comparison.shinkansen;
      const fli = comparison.flight;

      const shinHtml = (shin) ? `
        <div class="compare-item ${comparison.recommended === 'shinkansen' ? 'recommended' : ''}">
          <div class="compare-header">
            <strong>🚄 新幹線</strong>
            <span class="compare-time">約 ${formatTime(shin.time)}</span>
          </div>
          <div class="timeline-container">
            ${renderTimeline(shin.timeline)}
          </div>
        </div>
      ` : '';

      const fliNoTime = fli && fli.time == null;
      const fliUnverified = fli && fli.hasUnverifiedFlightLeg;
      const fliNoDirect = fli && fli.connectionRequired;
      const fliTimeNote = fliNoDirect
        ? `<div class="compare-time-note">※この出発空港からは直行便がないため、架空の合計時間は表示していません。上のチェックで別の空港を選ぶか、Yahoo!乗換案内でご確認ください。</div>`
        : (fliNoTime
          ? `<div class="compare-time-note">※直行便の有無・所要時間が未確認のため、架空の合計時間は表示していません。Yahoo!乗換案内でご確認ください。</div>`
          : (fliUnverified
            ? `<div class="compare-time-note">※フライトの所要時間・便の時刻が未検証のため、合計は最短の目安です（空港到着の60分後に搭乗できた場合）</div>`
            : ''));

      // ── 複数空港が使える駅：比較カード最上部に常時表示のチェック選択UI ──
      const candidates = (fli && fli.airportCandidates) || [];
      const selectedIdx = fli ? fli.selectedAirportIndex : -1;

      const airportSelectorHtml = (fli && candidates.length > 1) ? (() => {
        const destAirportName = fli.flightPair ? fli.flightPair.to : '';
        const items = candidates.map((cand, i) => {
          const isSelected = i === selectedIdx;
          const sameAirportCount = candidates.filter((c) => c.airport === cand.airport).length;
          const routeObj = generateFlightTimeline(stationName, dest.name, departTimeStr, i);
          const fRoute = destAirportName ? lookupFlightRoute(cand.airport, destAirportName) : null;
          const hasDirect = fRoute && typeof fRoute.durationMin === 'number' && !fRoute.connectionRequired;
          const noDirect = fRoute && fRoute.connectionRequired;
          const badgeHtml = hasDirect
            ? '<span class="airport-badge airport-badge-ok">直行便あり</span>'
            : (noDirect
              ? '<span class="airport-badge airport-badge-no">直行便なし</span>'
              : '<span class="airport-badge airport-badge-warn">要確認</span>');
          const totalText = routeObj && routeObj.time != null
            ? `片道 約${formatTime(routeObj.time)}`
            : (noDirect ? '要乗継' : '時間未確認');
          const accessVia = cand.via ? `（${this.escapeHtml(cand.via)}）` : '';
          const altSuffix = sameAirportCount > 1 && cand.via ? ` ${accessVia}` : (sameAirportCount > 1 ? `（${this.escapeHtml(cand.label.replace(/^[^\s]+\s*/, ''))}）` : '');
          const mark = isSelected ? '☑' : '☐';
          return `
            <button type="button" class="airport-choice-btn${isSelected ? ' is-selected' : ''}" role="radio" aria-checked="${isSelected ? 'true' : 'false'}" data-airport-index="${i}" data-dest="${this.escapeHtml(dest.name)}">
              <span class="acb-main">
                <span class="acb-check" aria-hidden="true">${mark}</span>
                <span class="acb-airport">${this.escapeHtml(cand.airport)}${altSuffix}</span>
                ${badgeHtml}
              </span>
              <span class="acb-sub">
                <span class="acb-access">${this.escapeHtml(cand.label)} 約${cand.durationMin}分</span>
                <span class="acb-total">${totalText}</span>
              </span>
            </button>`;
        }).join('');
        return `
          <div class="airport-selector" role="radiogroup" aria-label="使う出発空港を選ぶ">
            <div class="airport-selector-title">✈️ 使う出発空港を選ぶ</div>
            <div class="airport-choice-list">${items}</div>
          </div>`;
      })() : '';

      const fliVia = (fli && candidates.length > 1)
        ? `<div class="compare-via">${this.escapeHtml(candidates[selectedIdx] ? candidates[selectedIdx].airport : '')} 経由</div>`
        : '';

      const fliHeaderTime = fliNoDirect
        ? '直行便なし（要乗継）'
        : (fliNoTime ? '所要時間 要確認' : `約 ${formatTime(fli.time)}${fliUnverified ? '<span class="compare-time-mark">※</span>' : ''}`);

      const fliHtml = (fli) ? `
        <div class="compare-item ${comparison.recommended === 'flight' && !fliNoTime ? 'recommended' : ''}">
          <div class="compare-header">
            <strong>✈️ 飛行機</strong>
            <span class="compare-time${fliNoTime ? ' is-unverified' : ''}">${fliHeaderTime}</span>
          </div>
          ${fliVia}
          ${fliTimeNote}
          <div class="timeline-container">
            ${renderTimeline(fli.timeline)}
          </div>
        </div>
      ` : '';

      let conclusionText = '';
      const formatHoursStr = (mins) => {
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return m === 0 ? h + '時間' : h + '時間' + m + '分';
      };

      if (shin && fli && fli.time != null) {
        const shinT = formatHoursStr(shin.time);
        const fliT = formatHoursStr(fli.time);
        
        let reason = '';
        if (comparison.recommended === 'shinkansen') {
            if (shin.time <= fli.time) {
                reason = `🚄 所要時間も短く、乗り換え等の疲労も少ないため【新幹線】推奨`;
            } else {
                reason = `🚄 飛行機（約${fliT}）より少し時間はかかりますが、乗り換え等の疲労の少なさから【新幹線】推奨`;
            }
        } else {
            reason = `✈️ 新幹線（約${shinT}）より所要時間が短いため【飛行機】推奨`;
        }

        if (shin.time > 300 && fli.time > 300) {
            conclusionText = `⚠️ どちらも5時間を超えますが、比較するなら<br>${reason}`;
        } else if (shin.time > 300) {
            conclusionText = `✈️ 新幹線は5時間を超える（約${shinT}）ため、【飛行機】推奨`;
        } else if (fli.time > 300) {
            conclusionText = `🚄 飛行機は5時間を超える（約${fliT}）ため、疲労の少ない【新幹線】推奨`;
        } else {
            conclusionText = reason;
        }
      } else if (fli && fli.time == null) {
        const pair = fli.flightPair;
        const pairText = pair ? `${pair.from}→${pair.to}` : '選択中の空港';
        if (shin) {
          conclusionText = fli.connectionRequired
            ? `🚄 ${pairText}は直行便がないため比較できません（別の出発空港を選ぶか【新幹線】をご検討ください）`
            : `🚄 ${pairText}のフライト情報が未確認のため比較できません（Yahoo!乗換案内でご確認ください）`;
        } else {
          conclusionText = fli.connectionRequired
            ? `✈️ ${pairText}は直行便がありません。上で「直行便あり」の出発空港を選んでください`
            : `✈️ ${pairText}の所要時間は未確認です。Yahoo!乗換案内でご確認ください`;
        }
      } else if (fli && fli.time != null) {
        conclusionText = `✈️ ${fli.flightPair ? `${fli.flightPair.from}→${fli.flightPair.to}（` : ''}直行便・片道 約${formatHoursStr(fli.time)}${fli.flightPair ? '）' : ''}`;
      } else {
         conclusionText = comparison.recommended === 'shinkansen' ? '🚄 【新幹線】推奨' : '✈️ 【飛行機】推奨';
      }

      const overLimitWarning = (() => {
        const rec = comparison[comparison.recommended];
        if (!rec || rec.time == null || rec.time <= 300) return '';

        const overMin = rec.time - 300;
        // 超過分は1時間未満になることもあるため「0時間10分」にならない書き方にする
        const overText = overMin >= 60 ? formatHoursStr(overMin) : `${overMin}分`;
        const recLabel = comparison.recommended === 'shinkansen' ? '新幹線ルート' : '飛行機ルート';
        const bothOver = shin && fli && shin.time != null && fli.time != null && shin.time > 300 && fli.time > 300;

        // 「夕方〜夜に着く」等を決め打ちで書くと5時間ちょうど付近のルートで
        // 事実と食い違う。行程の最終ノードから実際の到着時刻を取って提示する
        const recNodes = (rec.timeline || []).filter(i => i.type === 'node' && i.time);
        const lastNode = recNodes[recNodes.length - 1];
        const arriveText = lastNode
          ? `この行程だと <strong>${departTimeStr} 出発 → ${lastNode.time} 到着</strong>${lastNode.dayLabel ? `<strong>${lastNode.dayLabel}</strong>` : ''}で、初日は移動が中心になります。`
          : '初日は移動が中心になります。';

        // 未検証のフライト区間を含むかどうかで、注意の具体性を変える
        const pair = rec.flightPair;
        const unverifiedNote = rec.hasUnverifiedFlightLeg
          ? `とくに <strong>${pair ? `${pair.from}→${pair.to}` : 'フライト区間'}</strong> は直行便の有無すら未検証です。乗り継ぎが必要な場合、ここだけで数時間増えることがあります。`
          : '';

        return `
          <div class="over-limit-warning" role="alert">
            <div class="olw-head">
              <span class="olw-icon" aria-hidden="true">⚠️</span>
              <span class="olw-head-text">片道 約${formatHoursStr(rec.time)}：「疲れない旅」の目安（片道5時間）を <strong>${overText}</strong> 超えています</span>
            </div>
            <ul class="olw-body">
              <li>${bothOver
                    ? `新幹線・飛行機の<strong>どちらも5時間を超えます</strong>（新幹線 約${formatHoursStr(shin.time)} / 飛行機 約${formatHoursStr(fli.time)}）。`
                    : `最短の${recLabel}でも約${formatHoursStr(rec.time)}かかります。`}</li>
              <li><strong>実際の所要時間はさらに長くなる可能性があります。</strong>表示しているのは乗り換え・待ち時間を含む概算の積み上げで、未検証の区間を含みます。${unverifiedNote}</li>
              <li>${arriveText}2泊3日では現地で過ごせる時間がその分短くなります。</li>
              <li><strong>出発地または目的地の変更を強くおすすめします。</strong>それでもこの行程で進める場合は、各区間の実際の時刻を必ずご自身でご確認ください。</li>
            </ul>
          </div>
        `;
      })();

      transportHtml = `
        <div class="transport-comparison">
          ${airportSelectorHtml}
          <div class="comparison-title">💡 ${conclusionText}</div>
          ${overLimitWarning}
          <div class="comparison-grid">
            ${shinHtml}
            ${fliHtml}
          </div>
        </div>
      `;
    } else {
      // Fallback: use the transport mode defined in destination data
      this.state.recommendedTransport = dest.transportMode === 'flight' ? 'flight' : 'shinkansen';
    }

    const accessLabel = dest.transportMode === 'flight'
      ? (dest.airport && dest.station && dest.airport !== dest.station
        ? `📍 ${dest.airport} ⇄ ${dest.station}`
        : `📍 ${dest.airport || dest.station || '最寄り空港'}`)
      : `📍 ${dest.shinkansen || '新幹線'}の${dest.station}駅`;

    infoEl.innerHTML = `
      <div class="dest-info-card">
        <span class="dest-info-label">${accessLabel}</span>
        <span class="dest-info-highlights">${dest.highlights.join(' ・ ')}</span>
        ${transportHtml}
      </div>
    `;
  },

  updateLuggageDescription() {
    const val = document.querySelector('input[name="luggage"]:checked').value;
    const descriptions = {
      A: '最終日、宿に荷物を預けて観光後に宿へ戻り、そこから駅へ向かいます。宿周辺の観光が中心になります。',
      B: '最終日、駅のコインロッカーに預けてから観光。駅を起点に動ける範囲で観光します。',
      C: '荷物を持ち歩きます。身軽に動ける観光地に限定されますが、動線がシンプルです。',
    };
    document.getElementById('luggage-description').textContent = descriptions[val];
  },

  // ==== 実ダイヤへのスナップ（希望時刻 → 実在する列車） ====
  // 自由入力された時刻をそのまま使うと実在しない列車を前提にした行程になるため、
  // SHINKANSEN_SCHEDULES の実ダイヤから便を選ばせる。完全一致する便があるとき、
  // および選択の余地がないとき（A=B、または片側しか便が無い）は自動確定し、
  // 「早い便」と「最も近い便」が別々に存在するときだけユーザーに選ばせる。
  refreshTrainChoices() {
    const destKey = this.resolveDestination(document.getElementById('destination').value);
    const destName = destKey ? DESTINATIONS[destKey].name : '';
    // 公開版：departure欄は削除済み。選択中の駅名を使用する
    const stationName = this.getSelectedStationName();
    const trip = lookupTripSchedule(stationName, destName);

    const outbound = trip
      ? findScheduleOptions(trip.outbound, document.getElementById('departure-time').value, 'departure')
      : null;
    const inbound = trip
      ? findScheduleOptions(trip.inbound, document.getElementById('return-time').value, 'arrival')
      : null;

    this.state.scheduleOptions = { outbound, inbound };
    this.renderTrainChoice('departure-train-choice', 'outbound', outbound);
    this.renderTrainChoice('return-train-choice', 'inbound', inbound);
    this.updateSubmitGate();
  },

  // 1パターンを「見出し（基準時刻）」と「補足（反対側の時刻・所要・便名）」に整形する。
  // 往路は出発時刻、復路は帰宅到着時刻が利用者の関心事なので、そちらを見出しに置く。
  describeSchedulePattern(pattern, mode) {
    const first = pattern.steps[0];
    const last = pattern.steps[pattern.steps.length - 1];
    const totalMin = this.timeToMin(last.arr) - this.timeToMin(first.dep);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    const dur = h ? (m ? `${h}時間${m}分` : `${h}時間`) : `${m}分`;
    return mode === 'outbound'
      ? { title: `${first.dep} ${first.from}発`, detail: `${last.to} ${last.arr}着／所要${dur}／${pattern.pattern}` }
      : { title: `${last.arr} ${last.to}着`, detail: `${first.from} ${first.dep}発／所要${dur}／${pattern.pattern}` };
  },

  renderTrainChoice(containerId, mode, opts) {
    const el = document.getElementById(containerId);
    const wishLabel = mode === 'outbound' ? '出発' : '帰宅';

    // 実ダイヤ未整備の区間では何も出さず、従来どおりの概算計算に任せる
    if (!opts) {
      el.innerHTML = '';
      el.classList.remove('is-resolved');
      this.state.trainChoice[mode] = null;
      return;
    }

    const settle = (entry, noteHtml) => {
      this.state.trainChoice[mode] = entry.pattern.pattern;
      el.classList.add('is-resolved');
      el.innerHTML = `<p class="train-choice-note">${noteHtml}</p>`;
    };

    if (opts.exact) {
      const d = this.describeSchedulePattern(opts.exact.pattern, mode);
      settle(opts.exact, `ご希望の時刻ちょうどの列車があります：<strong>${d.title}</strong>（${d.detail}）`);
      return;
    }

    if (!opts.needsChoice) {
      const entry = opts.auto;
      const d = this.describeSchedulePattern(entry.pattern, mode);
      const warn = scheduleGapWarning(entry.diffMin);
      const warnHtml = warn ? ` <span class="train-choice-warning">${warn}</span>` : '';
      settle(
        entry,
        `ご希望の時刻に運行する列車がないため、<strong>${d.title}</strong>（希望より${formatScheduleDiff(entry.diffMin)}）になります。${d.detail}${warnHtml}`
      );
      return;
    }

    // ここから2択。以前の選択が今回の候補にも残っていれば選択状態を引き継ぐ
    el.classList.remove('is-resolved');
    const candidates = [
      { key: 'A', entry: opts.earlier, caption: '希望より早い便' },
      { key: 'B', entry: opts.nearest, caption: '希望に最も近い便' },
    ];
    const previous = this.state.trainChoice[mode];
    const stillValid = candidates.some((c) => c.entry.pattern.pattern === previous);
    if (!stillValid) this.state.trainChoice[mode] = null;

    const optionsHtml = candidates
      .map(({ key, entry, caption }) => {
        const d = this.describeSchedulePattern(entry.pattern, mode);
        const warn = scheduleGapWarning(entry.diffMin);
        const warnHtml = warn ? `<span class="train-choice-warning">${warn}</span>` : '';
        const id = `${mode}-train-${key.toLowerCase()}`;
        const checked = entry.pattern.pattern === this.state.trainChoice[mode] ? ' checked' : '';
        return `
          <div class="train-choice-option">
            <input type="radio" name="${mode}-train" id="${id}" value="${entry.pattern.pattern}"${checked}>
            <label for="${id}">
              <span class="train-choice-letter">${key}</span>
              <span class="train-choice-text">
                <span class="train-choice-title">${d.title}（希望より${formatScheduleDiff(entry.diffMin)}）</span>
                <span class="train-choice-desc">${caption}／${d.detail}</span>
                ${warnHtml}
              </span>
            </label>
          </div>`;
      })
      .join('');

    el.innerHTML = `
      <p class="train-choice-lead">ご希望の${wishLabel}時刻ちょうどに走る列車がありません。どちらの便にしますか？</p>
      <div class="train-choice-options">${optionsHtml}</div>
    `;

    el.querySelectorAll(`input[name="${mode}-train"]`).forEach((radio) => {
      radio.addEventListener('change', () => {
        this.state.trainChoice[mode] = radio.value;
        this.updateSubmitGate();
      });
    });
  },

  // 未選択の列車が残っている間は送信ボタンを押せなくし、何が足りないかを明示する
  updateSubmitGate() {
    const { outbound, inbound } = this.state.scheduleOptions;
    const pending = [];
    if (outbound && outbound.needsChoice && !this.state.trainChoice.outbound) pending.push('出発時刻');
    if (inbound && inbound.needsChoice && !this.state.trainChoice.inbound) pending.push('帰宅希望時刻');

    document.getElementById('btn-submit-input').disabled = pending.length > 0;
    document.getElementById('input-submit-hint').textContent = pending.length
      ? `${pending.join('と')}の列車を選んでください`
      : '';
  },

  // 選択済みのパターン本体を取り出す（行程生成側から使う）。未確定なら null
  getSelectedSchedule() {
    const destKey = this.resolveDestination(this.state.inputs.destination);
    const destName = destKey ? DESTINATIONS[destKey].name : '';
    const trip = lookupTripSchedule(this.state.inputs.departure, destName);
    if (!trip) return null;
    const pick = (patterns, name) => patterns.find((p) => p.pattern === name) || null;
    return {
      outbound: pick(trip.outbound, this.state.trainChoice.outbound),
      inbound: pick(trip.inbound, this.state.trainChoice.inbound),
    };
  },

  generateHotelCandidates() {
    const destKey = this.resolveDestination(this.state.inputs.destination);
    if (!destKey) {
      const infoEl = document.getElementById('destination-info');
      infoEl.innerHTML = '<div class="dest-info-card dest-info-notice">このエリアはまだ準備中です。現在は北海道エリアのみに対応しています。</div>';
      return false;
    }
    const dest = DESTINATIONS[destKey];

    const container = document.getElementById('hotels-list');
    container.innerHTML = '';

    document.getElementById('hotels-area-name').textContent = dest.name;
    
    // Add Recommendation
    const transportRec = document.getElementById('transport-recommendation');
    if (transportRec) {
      const dep = this.state.inputs.departure || '';
      const destId = this.state.inputs.destination;
      const selectedDest = window.DESTINATIONS ? window.DESTINATIONS[destId] : null;
      // Use the recommendation already computed and saved in updateDestinationInfo
      const isShinkansen = this.state.recommendedTransport === 'shinkansen';
      const mode = isShinkansen ? '新幹線' : '飛行機';
      const reason = isShinkansen ? '乗り換えが少なく座ったまま移動できるため疲れにくいです。' : '移動時間が圧倒的に短いため疲れにくいです。';
      
      transportRec.innerHTML = `
        <h2 style="font-size:1.2rem; margin-top:0; color:var(--color-primary);">${isShinkansen ? '🚅' : '✈️'} あなたへのオススメ移動手段：${mode}</h2>
        <p style="margin:5px 0 0 0; color:#333;">出発地（${dep}周辺）から${selectedDest ? selectedDest.name : "目的地"}へのアクセスは、${reason}</p>
      `;
    }

    // Sort hotels by price descending (高い順)
    const availableHotels = (dest.hotels || [])
      .filter((hotel) => this.isHotelAvailable(hotel, this.state.inputs.departureDate))
      .sort((a, b) => (b.pricePerNight || 0) - (a.pricePerNight || 0));

    availableHotels.forEach((hotel) => {
      const card = document.createElement('div');
      card.className = 'hotel-card';

      card.innerHTML = `
        <div class="hotel-card-header">
          <div class="hotel-title-group">
            <h3><a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(hotel.name + ' ' + dest.name)}" target="_blank" rel="noopener" class="hotel-map-link">${hotel.name}</a></h3>
            <span class="hotel-type">${hotel.type || '宿泊施設'}</span>
          </div>
          <div class="hotel-price-badge">
            <span class="hotel-price-label">宿泊目安</span>
            <span class="hotel-price-val">¥${(hotel.pricePerNight || 0).toLocaleString()}</span>
            <span class="hotel-price-unit">/泊</span>
          </div>
        </div>
        <div class="hotel-card-body">
          <div class="hotel-features">
            ${(hotel.features || []).map((f) => `<span class="feature-tag">${f}</span>`).join('')}
          </div>
          <div class="hotel-details">
            <div class="hotel-detail-item">
              <span class="detail-icon">🚕</span>
              <span>${dest.cityStation || dest.station}からタクシー約${hotel.taxiFromCityStation}分</span>
            </div>
            <div class="hotel-detail-item">
              <span class="detail-icon">📍</span>
              <span>${hotel.area}</span>
            </div>
            <div class="hotel-detail-item">
              <span class="detail-icon">🍽️</span>
              <span>${hotel.dinnerIncluded ? '夕食付' : '夕食なし'}・${hotel.breakfastIncluded ? '朝食付' : '朝食なし'}</span>
            </div>
            <div class="hotel-detail-item">
              <span class="detail-icon">🗺️</span>
              <span><a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(hotel.name + ' ' + dest.name)}" target="_blank" rel="noopener" style="color:var(--color-primary);text-decoration:underline;">Googleマップで位置を見る</a></span>
            </div>
          </div>
          <button class="btn btn-secondary btn-simulate" data-hotel-id="${hotel.id}">
            この宿で決定して次へ
          </button>
        </div>
      `;

      card.querySelector('.btn-simulate').addEventListener('click', async () => {
        this.state.selectedHotel = hotel;
        this.showStep('yahoo-data');
        window.scrollTo(0, 0);
      });

      container.appendChild(card);
    });

    const customCard = document.createElement('div');
    customCard.className = 'hotel-card';
    customCard.innerHTML = `
      <div class="hotel-card-header">
        <div class="hotel-title-group">
          <h3>🔗 自分でホテルを指定する</h3>
          <span class="hotel-type">URL貼り付け</span>
        </div>
      </div>
      <div class="hotel-card-body">
        <p style="font-size:0.9rem; color:#666; margin-bottom:12px; line-height:1.5;">
          候補以外のホテルを使いたい場合、ホテル名とURLを入力してください。<br>
          じゃらん・楽天トラベル・公式サイト等のURLを貼り付けられます。
        </p>
        <div style="margin-bottom:10px;">
          <label style="font-weight:bold; font-size:0.9rem; color:#444; display:block; margin-bottom:4px;">ホテル名</label>
          <input type="text" id="custom-hotel-name" placeholder="例：○○ホテル" style="width:100%; padding:10px; border:2px solid #ccc; border-radius:8px; font-size:1rem; box-sizing:border-box;">
        </div>
        <div style="margin-bottom:10px;">
          <label style="font-weight:bold; font-size:0.9rem; color:#444; display:block; margin-bottom:4px;">ホテルのURL（任意）</label>
          <input type="url" id="custom-hotel-url" placeholder="https://..." style="width:100%; padding:10px; border:2px solid #ccc; border-radius:8px; font-size:1rem; box-sizing:border-box;">
        </div>
        <div style="margin-bottom:12px;">
          <label style="font-weight:bold; font-size:0.9rem; color:#444; display:block; margin-bottom:4px;">駅からの所要時間（タクシー、分）</label>
          <input type="number" id="custom-hotel-taxi" placeholder="例：10" min="1" max="120" style="width:120px; padding:10px; border:2px solid #ccc; border-radius:8px; font-size:1rem;">
        </div>
        <button class="btn btn-secondary btn-simulate" id="btn-custom-hotel-select" style="width:100%;">
          このホテルで決定して次へ
        </button>
        <p id="custom-hotel-error" style="color:#e74c3c; font-size:0.85rem; margin-top:8px; display:none;"></p>
      </div>
    `;
    container.appendChild(customCard);

    customCard.querySelector('#btn-custom-hotel-select').addEventListener('click', () => {
      const nameVal = document.getElementById('custom-hotel-name').value.trim();
      const urlVal = document.getElementById('custom-hotel-url').value.trim();
      const taxiVal = parseInt(document.getElementById('custom-hotel-taxi').value) || 0;
      const errEl = document.getElementById('custom-hotel-error');

      if (!nameVal) {
        errEl.textContent = 'ホテル名を入力してください。';
        errEl.style.display = 'block';
        return;
      }
      if (taxiVal < 1) {
        errEl.textContent = '駅からの所要時間を入力してください（1分以上）。';
        errEl.style.display = 'block';
        return;
      }
      errEl.style.display = 'none';

      this.state.selectedHotel = {
        id: 'custom',
        name: nameVal,
        type: 'ユーザー指定',
        features: urlVal ? [`<a href="${urlVal}" target="_blank" rel="noopener" style="color:#2980b9;">ホテル詳細ページ</a>`] : [],
        taxiFromCityStation: taxiVal,
        area: 'ユーザー指定',
        pricePerNight: 0,
        dinnerIncluded: false,
        breakfastIncluded: false,
        customUrl: urlVal || null,
      };
      this.showStep('yahoo-data');
      window.scrollTo(0, 0);
    });

    return true;
  },

  
  isHotelAvailable(hotel, departureDateStr) {
    if (!hotel.closedPeriod || !departureDateStr) return true;

    const tripStart = departureDateStr;
    const tripEndDate = new Date(`${departureDateStr}T00:00:00`);
    tripEndDate.setDate(tripEndDate.getDate() + 2);
    const tripEnd = `${tripEndDate.getFullYear()}-${String(tripEndDate.getMonth() + 1).padStart(2, '0')}-${String(tripEndDate.getDate()).padStart(2, '0')}`;

    const { start: closedStart, end: closedEnd } = hotel.closedPeriod;
    const overlaps = tripStart <= closedEnd && closedStart <= tripEnd;
    return !overlaps;
  },

  
  timeToMin(timeStr) {
    if (!timeStr) return 0;
    const [h, m] = timeStr.split(':').map(Number);
    return h * 60 + m;
  },

  minToTime(min) {
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  },

  routeKey(stationName, dest) {
    const normalized = stationName.replace(/駅$/, '');
    const destName = dest.station === '小田原駅' ? '小田原' : dest.name;
    return `${normalized}-${destName}`;
  },

  // 実運賃が確認済みの区間なら詳細データを、なければ null を返す
  lookupTravelTime(stationName, dest) {
    const key = this.routeKey(stationName, dest);
    const fare = SHINKANSEN_FARES[key];
    if (fare) return fare.duration_min;
    
    const time = getTravelTimes()[key];
    if (time) return time;
    
    if (dest.transportMode === 'flight') {
      // 飛行機利用の概算：空港までの移動・待機・フライト時間を合算した基準時間
      return dest.travelTimeFromTokyo || 210;
    }
    return 120;
  },

  // 実運賃が確認済みの区間なら詳細データを、なければ null を返す
  lookupFareData(stationName, dest) {
    return SHINKANSEN_FARES[this.routeKey(stationName, dest)] || null;
  },

  
  
  estimateTaxiFare(destName, minutes) {
    if (typeof getTaxiFareData !== 'undefined') {
      const taxiFareData = getTaxiFareData(destName);
      if (taxiFareData) {
        const estimatedKm = minutes * 0.5;
        const extraM = Math.max(0, (estimatedKm - taxiFareData.initial_fare.distance_km) * 1000);
        return (
          taxiFareData.initial_fare.yen +
          Math.ceil(extraM / taxiFareData.additional_fare.distance_m) * taxiFareData.additional_fare.yen
        );
      }
    }
    return minutes * 500;
  },

  makeTransfer(icon, title, duration, cost, rl = null) {
    return { type: 'transfer', icon, title, duration: duration, cost: cost, reliability: rl };
  },
  
  lookupAreaTaxi(area, dest) {
    if (area === '__station__') return 0;
    const spot = dest.spots && dest.spots.find(s => s.area === area);
    return spot ? spot.taxiFromCityStation : null;
  },

  inferEventLocation(event, hotel, dest) {
    if (event.type === 'transfer') return null;
    const hotelLoc = { venue: hotel.name, area: hotel.area, taxiFromCityStation: hotel.taxiFromCityStation };
    if (event.type === 'transport') {
      // 「ホテルを出発」だけは type='transport' だが、いる場所は駅ではなく宿。
      // 駅（駅から0分）として扱うと、宿を出ただけなのに「いったん駅まで戻って
      // から出かけた」と読まれ、経路効率チェックが大きな迂回だと誤検出する
      // （例: 積丹・お宿 かさい で「推定 +70分の迂回」）。
      // 他の transport（コインロッカー、駅 到着／出発）は実際に駅なのでそのまま
      if ((event.title || '').includes('ホテルを出発')) return hotelLoc;
      const stationName = dest.cityStation || dest.station;
      return { venue: stationName, area: '__station__', taxiFromCityStation: 0 };
    }
    if (event.type === 'hotel') return hotelLoc;
    if (event.type === 'food') {
      const name = event.title;
      if (name.includes('ホテルで')) return hotelLoc;
      
      const r = [...(dest.restaurants?.dinner || []), ...(dest.restaurants?.lunch || []), ...(dest.restaurants?.snack || [])].find(d => name.includes(d.name));
      const area = r ? r.area : '__unknown__';
      return { venue: name, area, taxiFromCityStation: this.lookupAreaTaxi(area, dest) };
    }
    if (event.type === 'sightseeing' || event.type === 'spot') {
      const s = dest.spots && dest.spots.find(sp => sp.name === event.title);
      if (s) return { venue: event.title, area: s.area, taxiFromCityStation: s.taxiFromCityStation };
      // 「駅周辺でお土産購入」のような最終日の文言は、実在のスポットではなく
      // アプリが作る案内で、いる場所は駅そのもの。これを '__unknown__' のままにすると
      // 駅からの分数が分からず、駅にいるのに「約0分・初乗り運賃だけのタクシー移動」が
      // 入ってしまう（荷物パターンB・Cの最終日で発生）。駅として返すと、
      // 隣の駅イベントと venue が一致するので fillMovementGaps の
      // 「同じ場所＝移動なし（自由時間）」の分岐に乗る
      if (/^(駅周辺|駅・空港周辺)/.test(event.title || '')) {
        const stationName = dest.cityStation || dest.station;
        return { venue: stationName, area: '__station__', taxiFromCityStation: 0 };
      }
      // 1日目に枠へ収まる見どころが無かったときの「周辺を散策」も、
      // アプリが作る案内で、いる場所は宿そのもの。宿として返すと
      // 隣の宿イベントと venue が一致し、移動行とタクシー代が出なくなる
      if (event.title === '周辺を散策') return hotelLoc;
      return { venue: event.title, area: '__unknown__', taxiFromCityStation: null };
    }
    return { venue: '__unknown__', area: '__unknown__', taxiFromCityStation: null };
  },

  checkRouteEfficiency(dayArrays, hotel, dest) {
    const warnings = [];
    const dayLabels = ['1日目', '2日目', '3日目'];

    dayArrays.forEach((events, dayIdx) => {
      const locations = [];
      for (const ev of events) {
        if (ev.type === 'transfer') continue;
        const loc = this.inferEventLocation(ev, hotel, dest);
        if (!loc || loc.area === '__unknown__' || loc.taxiFromCityStation == null) continue;
        // 宿での出来事（朝食・チェックアウト・荷物の預け入れと受け取り・帰還・
        // ホテルを出発）は、観光の寄り道ではなく、その日の起点と終点にあたる。
        // 判定の並びに入れると「宿へ戻ってまた出かける」が迂回に見えてしまうため、
        // 前後どちらにも使わない。名前ではなく場所で見る（宿の名前が付いた
        // レストランを巻き込まないため）
        if (loc.venue === hotel.name) continue;
        locations.push({ name: ev.title, area: loc.area, dist: loc.taxiFromCityStation });
      }

      for (let i = 1; i < locations.length - 1; i++) {
        const prev = locations[i - 1];
        const curr = locations[i];
        const next = locations[i + 1];
        if (prev.area === curr.area || curr.area === next.area || prev.area === next.area) continue;
        // 前後どちらかが「到着駅/出発駅」（__station__）のときは警告しない。
        // 駅からの所要分は、空港型の地域（cityStation 導入後も）で特に、
        // 実際のアクセス（空港連絡バスなど）と細部が合わないことがあり、
        // 駅発着が絡む並びは「迂回」ではなく通常の行程として誤検出しやすい
        // （例: 帯広駅 到着 → 幸福駅 → 夕食。実測で120通り中5件がこれだった）。
        // 120通りで再集計し、この条件により本物の警告（摩周湖6件）は
        // 影響を受けないことを確認済み
        if (prev.area === '__station__' || next.area === '__station__') continue;

        const prevDist = prev.dist;
        const currDist = curr.dist;
        const nextDist = next.dist;

        const goingOut = currDist > prevDist && currDist > nextDist;
        const goingIn  = currDist < prevDist && currDist < nextDist;
        const backtrack = goingOut || goingIn;

        if (backtrack) {
          const detour = Math.abs(prevDist - currDist) + Math.abs(currDist - nextDist);
          const direct = Math.abs(prevDist - nextDist);
          const wastedMin = detour - direct;

          if (wastedMin >= 15) {
            const direction = goingOut ? '遠い地点を経由してから戻る' : '近い地点を経由してから再び遠くへ';
            warnings.push(
              `【${dayLabels[dayIdx]}】${prev.name} → <strong>${curr.name}</strong> → ${next.name}：${direction}ルートです（推定 +${wastedMin}分の迂回）`
            );
          }
        }
      }
    });
    return warnings;
  },

  // 現地移動はいずれも「駅からの所要分の差」から機械的に導いた値であり、
  // 実際の経路検索の結果ではない。運賃も所要分から距離を逆算した概算なので、
  // すべて ESTIMATED（目安）として扱う
  estimateMovement(fromLoc, toLoc, hotel, dest) {
    const walkRl = reliability(RELIABILITY.ESTIMATED, {
      note: '同一エリア内とみなした概算です',
    });
    const taxiRl = reliability(RELIABILITY.ESTIMATED, {
      note: '駅からの所要時間の差から求めた概算です。運賃は所要分から距離を逆算しています',
    });

    if (fromLoc.area === toLoc.area && fromLoc.area !== '__unknown__' && fromLoc.area !== '__station__') {
      return this.makeTransfer('🚶', '徒歩で移動', '約5分', null, walkRl);
    }
    const fromTaxi = fromLoc.taxiFromCityStation;
    const toTaxi = toLoc.taxiFromCityStation;
    if (fromTaxi != null && toTaxi != null) {
      const diff = Math.abs(fromTaxi - toTaxi);
      const est = Math.max(10, diff + 5);
      return this.makeTransfer('🚕', 'タクシー等で移動', `約${est}分`, `¥${this.estimateTaxiFare(dest.name, est).toLocaleString()}`, taxiRl);
    }
    if (fromTaxi != null || toTaxi != null) {
      const est = fromTaxi != null ? fromTaxi : toTaxi;
      // 0分のときは、相手の場所が分からないまま駅（0分）だけが取れている状態で、
      // 距離を推し量れない。ここで数字を作ると「約0分」と初乗り運賃だけの
      // 移動行になってしまうため、下の「移動」（時間も運賃も出さない）に任せる。
      // 駅まわりの通常のイベントは inferEventLocation で駅として扱われ、
      // fillMovementGaps の「同じ場所＝移動なし」で先に処理されるので、
      // ここに落ちてくるのは場所を特定できなかったときだけ
      if (est > 0) {
        return this.makeTransfer('🚕', 'タクシー等で移動', `約${est}分`, `¥${this.estimateTaxiFare(dest.name, est).toLocaleString()}`, taxiRl);
      }
    }
    return this.makeTransfer('🔄', '移動', '', null, taxiRl);
  },

  // タクシー以外に使える手段（シャトルバス・市電・路線バス・JR・徒歩など）を移動行の下に添える。
  // 対象の地域と区間は data.js の LOCAL_ALT_TRANSPORT に登録したものだけ。登録のない地域・区間では何もしない。
  // 日程（時刻・所要時間の計算）には一切影響させず、表示用の detail だけに書く。
  // 値ごとに確からしさが違うので信頼度バッジを添える（登録時に reliability を持たせる）。
  // 1日目に行く見どころを選ぶ。
  // 1日目は「宿に着く → 60分休む → 見どころ → 120分後に夕食」という組み立てで、
  // 見どころに使える枠は 120分（DAY1_SPOT_BUDGET_MIN）しかない。
  // ここに「宿からの往復の移動 ＋ 滞在時間」が収まるものだけを候補にする。
  // 2日目に使う spots[0] / spots[1] は候補から外す（同じ場所を2回出さない）。
  // 収まるものが無ければ null を返し、呼び出し側が「周辺を散策」を出す。
  DAY1_SPOT_BUDGET_MIN: 120,

  pickDay1Spot(dest, hotel) {
    const spots = (dest && dest.spots) || [];
    if (!spots.length) return null;
    const hotelTaxi = parseInt(hotel && hotel.taxiFromCityStation);
    const base = isNaN(hotelTaxi) ? 15 : hotelTaxi;

    const candidates = [];
    for (let i = 0; i < spots.length; i++) {
      if (i === 0 || i === 1) continue; // 2日目に出す分
      const s = spots[i];
      if (!s) continue;
      const taxi = s.taxiFromCityStation;
      if (taxi == null) continue;
      // estimateMovement と同じ式。片道の見積もり
      const oneWay = Math.max(10, Math.abs(taxi - base) + 5);
      const need = oneWay * 2 + (s.duration || 0);
      if (need > this.DAY1_SPOT_BUDGET_MIN) continue;
      candidates.push({ spot: s, need, duration: s.duration || 0, index: i });
    }
    if (!candidates.length) return null;

    // 枠に収まるものが複数あるときは、元の並び順（データに先に書かれたもの）を採る。
    // 並び順は目的地ごとの「おすすめ順」なので、これを尊重する。
    // 滞在時間の長さで選ぶと、近くて短い見どころより遠いものが選ばれ、
    // タクシー代がかえって増えることがある（登別・積丹で実測）
    candidates.sort((a, b) => a.index - b.index);
    return candidates[0].spot;
  },

  // 運行する期間が決まっている路線（knownPeriods あり）について、
  // 旅行の3日間と重なる期間を探す。
  // 戻り値
  //   { state: 'always' }                     … 期間の登録が無い（通年扱い。今までどおり）
  //   { state: 'unknownDate' }                … 旅行日が分からない（今までどおり出す）
  //   { state: 'in', period }                 … 重なる期間がある
  //   { state: 'out', coverage, periods }     … どの期間とも重ならない
  // 判定は宿の休館（isHotelAvailable）と同じ考え方で、出発日から2泊3日の
  // 3日間と期間が重なるかを見る。3日のうち一部でも重なれば「運行あり」とする
  findOperatingPeriod(route, departureDateStr) {
    const periods = route && route.operatingPeriods;
    if (!periods || !periods.length) return { state: 'always' };
    if (!departureDateStr) return { state: 'unknownDate' };

    const endDate = new Date(`${departureDateStr}T00:00:00`);
    if (isNaN(endDate.getTime())) return { state: 'unknownDate' };
    endDate.setDate(endDate.getDate() + 2);
    const tripStart = departureDateStr;
    const tripEnd = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, '0')}-${String(endDate.getDate()).padStart(2, '0')}`;

    const hit = periods.find((p) => p.from && p.to && tripStart <= p.to && p.from <= tripEnd);
    if (hit) return { state: 'in', period: hit };
    return { state: 'out', coverage: route.periodsCoverage || 'official-partial', periods };
  },

  // 「2026年6月1日」の形にそろえる（データは 'YYYY-MM-DD'）
  formatPeriodDate(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return String(ymd || '');
    return `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日`;
  },

  attachAlternativeTransport(transfer, fromLoc, toLoc, dest, departureDate = null) {
    if (!dest || typeof LOCAL_ALT_TRANSPORT === 'undefined') return transfer;
    const H = LOCAL_ALT_TRANSPORT[dest.name];
    if (!H) return transfer;
    // area 名を、登録表で使っている名前にそろえる（'__station__' は到着駅・出発駅）
    const norm = (l) => {
      if (!l || !l.area) return null;
      if (l.area === '__station__') return H.stationArea;
      return (H.areaAliases && H.areaAliases[l.area]) || l.area;
    };
    const f = norm(fromLoc);
    const t = norm(toLoc);
    if (!f || !t || f === t) return transfer;

    const yen = (n) => `¥${n.toLocaleString()}`;
    const badge = (rl) => this.renderReliabilityBadge(rl);
    // バッジは時刻・金額と同じ span に入れる。別の要素にするとスマホ幅で
    // バッジだけが次の行に取り残される（360px幅で実測）
    const time = (min, rl) => (min == null ? '' : `<span class="alt-time">約${min}分${badge(rl)}</span>`);
    const money = (r) => {
      if (r.fareYen == null || r.fareYen === 0) return '';
      const max = r.fareYenMax;
      const one = max ? `${yen(r.fareYen)}〜${max.toLocaleString()}` : yen(r.fareYen);
      const two = max ? `${yen(r.fareYen * 2)}〜${(max * 2).toLocaleString()}` : yen(r.fareYen * 2);
      return `<span class="alt-cost">1人${one}${badge(r.fareRl)}</span><span class="alt-sub">（2人で${two}）</span>`;
    };
    // 補足行はバッジを行頭に置く。末尾に置くと最終行がバッジだけになる
    const sub = (rl, text) => `<div class="alt-row alt-sub">${badge(rl)}${this.tgNoOrphanTail(text)}</div>`;
    const rows = [];

    for (const r of H.routes) {
      const forward = r.between[0] === f && r.between[1] === t;
      const reverse = !r.oneWay && r.between[1] === f && r.between[0] === t;
      if (!forward && !reverse) continue;
      const ends = r.endLabels || r.between;
      const [a, b] = forward ? [ends[0], ends[1]] : [ends[1], ends[0]];
      const head = b == null ? `${a}から${r.label}なら` : `${a}から${r.label}で${b}まで`;

      // 運行する期間が決まっている路線は、旅行日に当たる期間の運賃・所要時間を使う。
      // どの期間にも当たらないときは、数字を出さずに事実だけを書く
      const op = this.findOperatingPeriod(r, departureDate);
      const shown = op.state === 'in'
        ? Object.assign({}, r, {
            fareYen: op.period.fareYen != null ? op.period.fareYen : r.fareYen,
            durationMin: op.period.durationMin != null ? op.period.durationMin : r.durationMin,
          })
        : r;

      // 本文に出す注意（caveat）は、所要時間・運賃・補足のうち持っているものをすべて出す
      const caveats = [r.durationRl, r.fareRl, r.noteRl]
        .filter((rl, idx, arr) => rl && rl.caveat && arr.indexOf(rl) === idx)
        .map((rl) => this.renderReliabilityCaveat(rl)).join('');

      if (op.state === 'out') {
        // 期間外。公式に出ている期間だけを事実として書き、運賃も所要時間も出さない。
        // 'official-partial' は「公式が出している期間がこれだけ」という意味なので、
        // ここで「運休」と書いてはいけない（公式がそう書いていないため）
        const list = (op.periods || [])
          .map((p) => `${p.label || ''}が${this.formatPeriodDate(p.from)}から${this.formatPeriodDate(p.to)}まで`)
          .join('、');
        const msg = op.coverage === 'official-complete'
          ? `この路線は、旅行の時期には運行がありません。運行するのは、${list}です`
          : `この時期の運行は、公式に出ていません。公式に出ている運行期間は、${list}です。乗る時期の運行を${this.tgNoOrphanTail('お確かめください')}`;
        rows.push(`<div class="alt-row alt-head"><span class="alt-label">${r.icon} ${this.tgNoOrphanTail(head)}</span></div>` +
          `<div class="rl-caveat">※ ${this.tgNoOrphanTail(msg)}</div>`);
        continue;
      }

      rows.push(`<div class="alt-row alt-head"><span class="alt-label">${r.icon} ${this.tgNoOrphanTail(head)}</span>${time(shown.durationMin, r.durationRl)}${money(shown)}</div>` +
        (r.note ? sub(r.noteRl, r.note) : '') + caveats);
    }
    if (!rows.length) return transfer;

    transfer.detail = `<div class="alt-transport">${rows.join('')}` +
      `<div class="alt-foot">※しおりの時間は<strong>タクシー利用の場合</strong>${this.tgNoOrphanTail('で組んでいます。上の手段を使うと所要時間が変わるため、日程には反映していません。')}</div></div>`;
    return transfer;
  },

  fillMovementGaps(events, hotel, dest, departureDate = null) {
    const result = [];
    for (let i = 0; i < events.length; i++) {
      result.push(events[i]);
      const current = events[i];
      const next = events[i + 1];
      
      if (!next || current.type === 'transfer' || next.type === 'transfer') continue;
      
      const currentLoc = this.inferEventLocation(current, hotel, dest);
      const nextLoc = this.inferEventLocation(next, hotel, dest);
      if (!currentLoc || !nextLoc) continue;

      if (currentLoc.venue === nextLoc.venue && currentLoc.venue !== '__unknown__') {
        if (current.time && next.time) {
          const gapMin = this.timeToMin(next.time) - this.timeToMin(current.time);
          let eventDur = current.duration || 0;
          if (!eventDur) {
            switch (current.type) {
              case 'food': eventDur = 60; break;
              case 'hotel': eventDur = 15; break;
              case 'sightseeing': eventDur = 60; break;
            }
          }
          const freeTime = gapMin - eventDur;
          if (freeTime >= 15) {
            const rounded = Math.round(freeTime / 5) * 5;
            let locLabel;
            if (currentLoc.venue === hotel.name) locLabel = '宿';
            else if (currentLoc.area === '__station__') locLabel = currentLoc.venue;
            else locLabel = currentLoc.area;
            result.push({
              type: 'transfer', icon: '⏳',
              title: `${locLabel}周辺で自由時間`,
              duration: `約${rounded}分`,
            });
          }
        }
        continue;
      }
      
      // Calculate stay duration based on next event time
      const transfer = this.estimateMovement(currentLoc, nextLoc, hotel, dest);
      this.attachAlternativeTransport(transfer, currentLoc, nextLoc, dest, departureDate);
      
      if (current.time && next.time) {
        const gapMin = this.timeToMin(next.time) - this.timeToMin(current.time);
        let eventDur = 0;
        if (current.type === 'food') eventDur = 60;
        else if (current.type === 'sightseeing') eventDur = 90;
        else if (current.type === 'hotel') eventDur = 15;
        
        let freeTime = gapMin - eventDur - parseInt((transfer.duration || '').replace(/[^0-9]/g, '') || 0);
        
        if (current.type !== 'transport') {
            current.detail = (current.detail ? current.detail + '<br>' : '') + `<span style="color:#666; font-size: 0.9em;">滞在の目安：約${eventDur}分</span>`;
        }
        
        if (freeTime >= 30) {
            const rounded = Math.round(freeTime / 5) * 5;
            let locLabel = currentLoc.venue;
            if (currentLoc.venue === hotel.name) locLabel = '宿';
            else if (currentLoc.area === '__station__') locLabel = currentLoc.venue;
            result.push({
              type: 'transfer', icon: '⏳',
              title: `${locLabel}周辺で自由時間・散策`,
              duration: `約${rounded}分`,
            });
        }
      }

      result.push(transfer);
    }
    return result;
  },

  
  autoCropBlackMargins(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        canvas.width = img.width;
        canvas.height = img.height;
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const data = imageData.data;
        
        let minX = canvas.width, maxX = 0;
        let minY = canvas.height, maxY = 0;
        
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            const i = (y * canvas.width + x) * 4;
            const r = data[i], g = data[i+1], b = data[i+2];
            // threshold for black (allow dark gray noise)
            if (r > 20 || g > 20 || b > 20) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        
        if (minX <= maxX && minY <= maxY) {
          if (minX > 0 || maxX < canvas.width - 1 || minY > 0 || maxY < canvas.height - 1) {
             const cropW = maxX - minX + 1;
             const cropH = maxY - minY + 1;
             const cropCanvas = document.createElement('canvas');
             cropCanvas.width = cropW;
             cropCanvas.height = cropH;
             const cropCtx = cropCanvas.getContext('2d');
             cropCtx.drawImage(img, minX, minY, cropW, cropH, 0, 0, cropW, cropH);
             resolve(cropCanvas.toDataURL('image/png'));
             return;
          }
        }
        resolve(dataUrl);
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  },

  getDinnerReservationLinks(day1, day2, day3, dest) {
    const dinners = [];
    [day1, day2, day3].forEach((day, i) => {
      day.forEach(e => {
        if (e.type === 'food' && !e.title.includes('ホテル')) {
          let names = [];
          if (e.title.includes('候補①')) {
             const parts = e.title.replace(/^夕食：/, '').split(' / ');
             parts.forEach(p => names.push(p.replace(/候補[①②]\s*/, '')));
          } else {
             names.push(e.title.replace(/^夕食：/, '').replace(/^昼食：/, ''));
          }
          
          names.forEach(name => {
             if (!dinners.find(d => d.name === name)) {
               const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dest.name + ' ' + name)}`;
               dinners.push({ name, url, day: `${i + 1}日目` });
             }
          });
        }
      });
    });
    if (dinners.length === 0) return '';
    return dinners.map(d => `
      <div class="reservation-link-item" style="background:#fff; border:1px solid #ddd; padding:10px; border-radius:8px; display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
        <div class="reservation-link-label" style="font-weight:bold;">🍽️ ${d.name} <span style="font-size:0.8em; color:#666;">(${d.day})</span></div>
        <a href="${d.url}" target="_blank" rel="noopener" class="btn btn-reservation btn-tabelog" style="background:#e67e22; color:#fff; text-decoration:none; padding:5px 15px; border-radius:4px; font-size:0.9em;">店舗情報を確認・予約する</a>
      </div>
    `).join('');
  },


  calculateTotalCost(hotel, day1Events, day2Events, day3Events) {
     let shinkansen = 60000; // rough estimate for 2 people round trip from Tokyo
     let accommodation = hotel.pricePerNight * 2 * 2; // 2 people, 2 nights
     
     let taxi = 0;
     [day1Events, day2Events, day3Events].forEach(day => {
        day.forEach(e => {
           if (e.cost && e.cost.includes('¥')) {
              taxi += parseInt(e.cost.replace(/[^0-9]/g, ''));
           }
        });
     });
     
     let food = 0;
     [day1Events, day2Events, day3Events].forEach(day => {
        day.forEach(e => {
           if (e.type === 'food') {
              if (e.title.includes('夕食') && !e.title.includes('ホテル')) food += 15000;
              else if (e.title.includes('昼食')) food += 4000;
              else if (e.title.includes('朝食') && !e.title.includes('ホテル')) food += 3000;
              else if (e.title.includes('候補')) food += 15000;
           }
        });
     });
     
     const total = shinkansen + accommodation + taxi + food;
     return { shinkansen, accommodation, taxi, food, total };
  },

  // ============================================================
  // 旅行代金（概算）カードの「実際の金額」
  // ============================================================
  // 概算の計算（calculateTotalCost）には一切混ぜない。利用者が自分で
  // 入力した「実際にかかった／かかる金額」を、別の状態として保存するだけ。
  // 保存先は、同じしおり（同じ行程）を特定するキーで分ける。
  // スマホ用リンク（buildShareUrl）には含めない＝snapshotInputs()とは
  // 別経路で、localStorageにしか書かない。

  ACTUAL_COST_PREFIX: 'koharu_actual_cost_',
  ACTUAL_COST_FIELDS: ['shinkansen', 'accommodation', 'taxi', 'food'],

  // 文字列を短いハッシュ値にする（localStorageのキーを短く保つためだけの
  // 用途で、暗号学的な強度は必要ない）
  hashString(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }
    return (h >>> 0).toString(36);
  },

  // 「同じしおり」を特定するキー。宿・日程・出発/帰着時刻・乗換案内で
  // 入力した到着/出発時刻・使った列車パターンが1つでも違えば別の行程とみなす
  buildActualCostKey(hotel, dest) {
    const inputs = this.snapshotInputs();
    const hotelKey = hotel
      ? (hotel.id === 'custom' ? `custom:${hotel.name}:${hotel.taxiFromCityStation}` : String(hotel.id))
      : '';
    const arrival = document.getElementById('hakodate-arrival-time')?.value || '';
    const departure = document.getElementById('hakodate-departure-time')?.value || '';
    const sig = JSON.stringify({
      d: inputs.destination, h: hotelKey, dd: inputs.departureDate, dt: inputs.departureTime,
      rt: inputs.returnTime, lp: inputs.luggagePattern, a: arrival, dep: departure,
      to: (inputs.trainChoice && inputs.trainChoice.outbound) || '',
      ti: (inputs.trainChoice && inputs.trainChoice.inbound) || '',
    });
    return this.ACTUAL_COST_PREFIX + this.hashString(sig);
  },

  // 保存されている「実際の金額」を読み込む。壊れたデータや範囲外の値は
  // 無視して未入力（null）扱いにする。3日分マトリックス（days）も保持し、
  // 旧データ（days なし）は1日目に入れた形で後方互換を維持する
  normalizeActualCosts(rawObj) {
    const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 999999) ? Math.round(v) : null;
    const src = (rawObj && typeof rawObj === 'object') ? rawObj : {};
    const days = {};
    const totals = {};
    this.ACTUAL_COST_FIELDS.forEach((f) => {
      const rawArr = (src.days && Array.isArray(src.days[f])) ? src.days[f] : null;
      if (rawArr) {
        days[f] = [num(rawArr[0]), num(rawArr[1]), num(rawArr[2])];
      } else {
        const legacy = num(src[f]);
        days[f] = [legacy, null, null];
      }
      const filled = days[f].filter((v) => v != null);
      totals[f] = filled.length ? filled.reduce((a, b) => a + b, 0) : null;
    });
    return {
      shinkansen: totals.shinkansen,
      accommodation: totals.accommodation,
      taxi: totals.taxi,
      food: totals.food,
      days,
    };
  },

  loadActualCosts(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return this.normalizeActualCosts(null);
      return this.normalizeActualCosts(JSON.parse(raw));
    } catch (e) {
      return this.normalizeActualCosts(null);
    }
  },

  saveActualCosts(key, values) {
    try {
      const normalized = this.normalizeActualCosts(values);
      localStorage.setItem(key, JSON.stringify(normalized));
      const metaMap = this.loadActualCostMeta();
      metaMap[key] = Date.now();
      localStorage.setItem(this.ACTUAL_COST_META_KEY, JSON.stringify(metaMap));
    } catch (e) {}
    this.scheduleDriveSync();
  },

  // 入力欄に入れられた文字列から、半角数字だけを取り出す
  // （全角数字→半角、数字以外の文字は無視）
  parseActualCostInput(raw) {
    const halfWidth = String(raw || '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
    const digits = halfWidth.replace(/[^0-9]/g, '');
    if (!digits) return null;
    return Math.min(parseInt(digits, 10), 999999);
  },

  // 入力済みの欄だけを足す。1つも入力が無ければ null（＝表示は「—」）
  computeActualTotal(values) {
    const filled = this.ACTUAL_COST_FIELDS
      .map((f) => values[f])
      .filter((v) => v != null && !isNaN(v));
    if (!filled.length) return null;
    return filled.reduce((a, b) => a + b, 0);
  },

  // 印刷用の表示（.actual-cost-print の中身）。
  // 入力済みなら金額、未入力なら手書きできる線（枠）を残す
  renderActualCostPrintInner(value) {
    return value == null ? '<span class="actual-cost-blankline">¥</span>' : `¥${value.toLocaleString()}`;
  },

  // 概算1項目分の見出し行＋「実際の金額」入力行をまとめて作る
  renderCostRowPair(labelHtml, estimateYen, fieldName, actualValue, estimateBorder, actualBorder) {
    return `
      <tr style="${estimateBorder}">
         <td style="padding: 10px 0;">${labelHtml}</td>
         <td style="text-align: right; padding: 10px 0;">¥${estimateYen.toLocaleString()}</td>
      </tr>
      <tr class="actual-cost-row" style="${actualBorder}">
         <td style="padding: 4px 0 10px 0;">↳ 実際の金額</td>
         <td style="text-align: right; padding: 4px 0 10px 0;">
           <span class="actual-cost-input-wrap no-print">
             <span class="actual-cost-yen">¥</span>
             <input type="text" inputmode="numeric" class="actual-cost-input"
                    data-field="${fieldName}" placeholder="未入力" maxlength="9"
                    value="${actualValue == null ? '' : actualValue.toLocaleString()}">
           </span>
           <span class="actual-cost-print" data-field="${fieldName}">${this.renderActualCostPrintInner(actualValue)}</span>
         </td>
      </tr>
    `;
  },

  // 3日分の「実際の金額」2次元マトリックス（項目×1〜3日目＋小計＋日別合計）を描画
  renderActualCostMatrix(actualValues, opts = {}) {
    const primary = opts.primary !== false;
    const title = opts.title || '📝 実際の金額（3日分・日別入力）';
    const norm = this.normalizeActualCosts(actualValues);
    const rows = [
      { field: 'shinkansen', label: '🚅 往復交通費' },
      { field: 'accommodation', label: '🏨 宿泊代' },
      { field: 'taxi', label: '🚌 現地移動費' },
      { field: 'food', label: '🍽️ 飲食代' },
    ];
    const fmt = (v) => (v == null ? '—' : `¥${v.toLocaleString()}`);
    const dayTotals = [0, 1, 2].map((d) => {
      const vals = rows.map((r) => norm.days[r.field][d]).filter((v) => v != null);
      return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
    });
    const grandTotal = this.computeActualTotal(norm);

    const bodyRows = rows.map((r) => {
      const cells = [0, 1, 2].map((d) => {
        const val = norm.days[r.field][d];
        return `
          <td class="acm-day-cell" data-day-label="${d + 1}日目">
            <span class="actual-cost-input-wrap acm-input-wrap no-print">
              <span class="actual-cost-yen">¥</span>
              <input type="text" inputmode="numeric" class="actual-cost-input actual-cost-day-input"
                     data-field="${r.field}" data-day="${d}" placeholder="0" maxlength="9"
                     aria-label="${r.label} ${d + 1}日目"
                     value="${val == null ? '' : val.toLocaleString()}">
            </span>
            <span class="actual-cost-print" data-field="${r.field}" data-day="${d}">${this.renderActualCostPrintInner(val)}</span>
          </td>`;
      }).join('');
      return `
        <tr class="acm-row">
          <th scope="row" class="acm-item-label">${r.label}</th>
          ${cells}
          <td class="acm-subtotal-cell" data-row-subtotal="${r.field}">${fmt(norm[r.field])}</td>
        </tr>`;
    }).join('');

    const dayId = (d) => (primary ? ` id="actual-day-total-${d}"` : '');
    const grandId = primary ? ' id="actual-total-cell"' : '';

    return `
      <div class="actual-cost-matrix-wrap">
        ${title ? `<h4 class="acm-title">${this.escapeHtml(title)}</h4>` : ''}
        <table class="actual-cost-matrix">
          <thead>
            <tr>
              <th class="acm-th-item">項目</th>
              <th>1日目</th>
              <th>2日目</th>
              <th>3日目</th>
              <th class="acm-th-sub">小計</th>
            </tr>
          </thead>
          <tbody>
            ${bodyRows}
          </tbody>
          <tfoot>
            <tr class="acm-total-row">
              <th scope="row" class="acm-total-label">日別合計</th>
              <td${dayId(0)} data-day-total="0" class="acm-day-total" data-day-label="1日目">${fmt(dayTotals[0])}</td>
              <td${dayId(1)} data-day-total="1" class="acm-day-total" data-day-label="2日目">${fmt(dayTotals[1])}</td>
              <td${dayId(2)} data-day-total="2" class="acm-day-total" data-day-label="3日目">${fmt(dayTotals[2])}</td>
              <td${grandId} data-grand-total="1" class="acm-grand-total">${fmt(grandTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    `;
  },

  // 任意のルート要素内の3日分マトリックスとメモ欄へイベントを束ねる共通関数
  bindActualCostMatrix(rootEl, key, meta = null, opts = {}) {
    if (!rootEl) return;
    const values = this.loadActualCosts(key);
    const totalCell = rootEl.querySelector('[data-grand-total="1"]');
    const memoInput = opts.memoEl || null;
    const fmt = (v) => (v == null ? '—' : `¥${v.toLocaleString()}`);

    const recomputeTotals = () => {
      this.ACTUAL_COST_FIELDS.forEach((f) => {
        const filled = values.days[f].filter((v) => v != null);
        values[f] = filled.length ? filled.reduce((a, b) => a + b, 0) : null;
        const subEl = rootEl.querySelector(`[data-row-subtotal="${f}"]`);
        if (subEl) subEl.textContent = fmt(values[f]);
      });
      [0, 1, 2].forEach((d) => {
        const filled = this.ACTUAL_COST_FIELDS.map((f) => values.days[f][d]).filter((v) => v != null);
        const dayTotal = filled.length ? filled.reduce((a, b) => a + b, 0) : null;
        const dayEl = rootEl.querySelector(`[data-day-total="${d}"]`);
        if (dayEl) dayEl.textContent = fmt(dayTotal);
      });
      const grand = this.computeActualTotal(values);
      if (totalCell) totalCell.textContent = fmt(grand);
    };

    const syncRecord = () => {
      if (!meta) return;
      const memo = memoInput ? memoInput.value.trim() : '';
      const hasActual = this.ACTUAL_COST_FIELDS.some((f) => values[f] != null);
      if (!hasActual && !memo) {
        this.deleteTripRecord(key);
        if (typeof opts.onChange === 'function') opts.onChange(values);
        return;
      }
      this.upsertTripRecord({
        id: key,
        destName: meta.destName,
        hotelName: meta.hotelName,
        departureDate: meta.departureDate,
        luggagePattern: meta.luggagePattern,
        estimates: { ...(meta.estimates || {}) },
        actuals: {
          shinkansen: values.shinkansen,
          accommodation: values.accommodation,
          taxi: values.taxi,
          food: values.food,
        },
        memo,
        updatedAt: new Date().toISOString().slice(0, 10),
      });
      if (typeof opts.onChange === 'function') opts.onChange(values);
    };

    rootEl.querySelectorAll('.actual-cost-day-input').forEach((input) => {
      input.addEventListener('input', () => {
        const field = input.dataset.field;
        const dayIdx = Number(input.dataset.day);
        if (!this.ACTUAL_COST_FIELDS.includes(field) || dayIdx < 0 || dayIdx > 2) return;
        const num = this.parseActualCostInput(input.value);
        input.value = num == null ? '' : num.toLocaleString();
        values.days[field][dayIdx] = num;

        const span = rootEl.querySelector(`.actual-cost-print[data-field="${field}"][data-day="${dayIdx}"]`);
        if (span) span.innerHTML = this.renderActualCostPrintInner(num);

        recomputeTotals();
        this.saveActualCosts(key, values);
        syncRecord();
      });
    });

    if (memoInput && !opts.skipMemoBind) {
      const existing = this.loadTripRecords().find((r) => r.id === key);
      if (existing && existing.memo) memoInput.value = existing.memo;
      memoInput.addEventListener('input', () => syncRecord());
    }
  },

  bindActualCostInputs(key, meta = null) {
    const card = document.querySelector('.cost-summary-card');
    if (!card) return;
    const memoInput = document.getElementById('trip-memo-input');
    this.bindActualCostMatrix(card, key, meta, { memoEl: memoInput });
  },

  refreshConfirmedCostMatrix() {
    const meta = this.state.currentTripCostMeta;
    const card = document.querySelector('.cost-summary-card');
    if (!meta || !card) return;
    const values = this.loadActualCosts(meta.key);
    const fmt = (v) => (v == null ? '—' : `¥${v.toLocaleString()}`);
    this.ACTUAL_COST_FIELDS.forEach((f) => {
      [0, 1, 2].forEach((d) => {
        const v = values.days[f][d];
        const input = card.querySelector(`.actual-cost-day-input[data-field="${f}"][data-day="${d}"]`);
        if (input) input.value = v == null ? '' : v.toLocaleString();
        const span = card.querySelector(`.actual-cost-print[data-field="${f}"][data-day="${d}"]`);
        if (span) span.innerHTML = this.renderActualCostPrintInner(v);
      });
      const subEl = card.querySelector(`[data-row-subtotal="${f}"]`);
      if (subEl) subEl.textContent = fmt(values[f]);
    });
    [0, 1, 2].forEach((d) => {
      const filled = this.ACTUAL_COST_FIELDS.map((f) => values.days[f][d]).filter((v) => v != null);
      const dayEl = card.querySelector(`[data-day-total="${d}"]`);
      if (dayEl) dayEl.textContent = fmt(filled.length ? filled.reduce((a, b) => a + b, 0) : null);
    });
    const grandEl = card.querySelector('[data-grand-total="1"]');
    if (grandEl) grandEl.textContent = fmt(this.computeActualTotal(values));
    const memoInput = document.getElementById('trip-memo-input');
    const rec = this.loadTripRecords().find((r) => r.id === meta.key);
    if (memoInput) memoInput.value = (rec && rec.memo) ? rec.memo : '';
  },

  // ============================================================
  // 学習する持ち物リスト・旅の記録データベース・次回への自動提案
  // ============================================================
  // 保存先はすべて端末内 localStorage のみ（koharu_ 接頭辞必須・サーバー送信なし）
  CUSTOM_CHECKLIST_KEY: 'koharu_checklist_custom',
  DELETED_CHECKLIST_KEY: 'koharu_checklist_deleted',
  CHECKLIST_CHECKED_PREFIX: 'koharu_checklist_checked_',
  TRIP_RECORDS_KEY: 'koharu_trip_records',
  DELETED_RECORDS_KEY: 'koharu_records_deleted',
  ACTUAL_COST_META_KEY: 'koharu_actual_cost_meta',
  DEFAULT_CHECKLIST_ITEMS: [
    '着替え（2泊3日分）',
    'スマホ充電器・モバイルバッテリー',
    '常備薬・洗面用具',
    '健康保険証・身分証',
    '現金・クレジットカード',
    '航空券・新幹線チケット等',
  ],
  COST_FIELD_LABELS: {
    shinkansen: '往復交通費',
    accommodation: '宿泊代',
    taxi: '現地移動費',
    food: '飲食代',
  },

  loadCustomChecklist() {
    try {
      const raw = localStorage.getItem(this.CUSTOM_CHECKLIST_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr
        .filter((x) => typeof x === 'string' && x.trim())
        .map((x) => x.trim().slice(0, 40))
        .slice(0, 50);
    } catch (e) {
      return [];
    }
  },

  saveCustomChecklist(items) {
    try {
      localStorage.setItem(this.CUSTOM_CHECKLIST_KEY, JSON.stringify(items.slice(0, 50)));
    } catch (e) {}
  },

  loadDeletedChecklistItems() {
    try {
      const raw = localStorage.getItem(this.DELETED_CHECKLIST_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()).slice(0, 50) : [];
    } catch (e) {
      return [];
    }
  },

  saveDeletedChecklistItems(items) {
    try {
      localStorage.setItem(this.DELETED_CHECKLIST_KEY, JSON.stringify(items.slice(0, 50)));
    } catch (e) {}
  },

  loadDeletedRecordIds() {
    try {
      const raw = localStorage.getItem(this.DELETED_RECORDS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()).slice(0, 50) : [];
    } catch (e) {
      return [];
    }
  },

  saveDeletedRecordIds(ids) {
    try {
      localStorage.setItem(this.DELETED_RECORDS_KEY, JSON.stringify(ids.slice(0, 50)));
    } catch (e) {}
  },

  loadActualCostMeta() {
    try {
      const raw = localStorage.getItem(this.ACTUAL_COST_META_KEY);
      const obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === 'object' ? obj : {};
    } catch (e) {
      return {};
    }
  },

  addCustomChecklistItem(rawText) {
    const text = String(rawText || '').trim().slice(0, 40);
    if (!text) return false;
    const current = this.loadCustomChecklist();
    if (this.DEFAULT_CHECKLIST_ITEMS.includes(text) || current.includes(text)) return false;
    current.push(text);
    this.saveCustomChecklist(current);
    const deleted = this.loadDeletedChecklistItems().filter((x) => x !== text);
    this.saveDeletedChecklistItems(deleted);
    this.scheduleDriveSync();
    return true;
  },

  removeCustomChecklistItem(text) {
    const next = this.loadCustomChecklist().filter((item) => item !== text);
    this.saveCustomChecklist(next);
    const deleted = this.loadDeletedChecklistItems();
    if (!deleted.includes(text)) {
      deleted.unshift(text);
      this.saveDeletedChecklistItems(deleted);
    }
    this.scheduleDriveSync();
  },

  loadChecklistChecked(key) {
    try {
      const raw = localStorage.getItem(this.CHECKLIST_CHECKED_PREFIX + key);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  },

  saveChecklistChecked(key, map) {
    try {
      localStorage.setItem(this.CHECKLIST_CHECKED_PREFIX + key, JSON.stringify(map));
    } catch (e) {}
    this.scheduleDriveSync();
  },

  loadTripRecords() {
    try {
      const raw = localStorage.getItem(this.TRIP_RECORDS_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.filter((r) => r && typeof r === 'object' && typeof r.id === 'string').slice(0, 30);
    } catch (e) {
      return [];
    }
  },

  saveTripRecords(records) {
    try {
      localStorage.setItem(this.TRIP_RECORDS_KEY, JSON.stringify(records.slice(0, 30)));
    } catch (e) {}
  },

  upsertTripRecord(record) {
    const stamped = Object.assign({}, record, {
      region: record.region || 'hokkaido',
      updatedAtMs: Date.now(),
    });
    const records = this.loadTripRecords().filter((r) => r.id !== stamped.id);
    records.unshift(stamped);
    this.saveTripRecords(records);
    const deleted = this.loadDeletedRecordIds().filter((x) => x !== stamped.id);
    this.saveDeletedRecordIds(deleted);
    this.scheduleDriveSync();
  },

  deleteTripRecord(id) {
    const records = this.loadTripRecords().filter((r) => r.id !== id);
    this.saveTripRecords(records);
    const deleted = this.loadDeletedRecordIds();
    if (!deleted.includes(id)) {
      deleted.unshift(id);
      this.saveDeletedRecordIds(deleted);
    }
    this.scheduleDriveSync();
  },

  updateTripRecordMemo(id, memo) {
    const records = this.loadTripRecords();
    const target = records.find((r) => r.id === id);
    if (!target) return;
    target.memo = String(memo || '').trim().slice(0, 300);
    target.updatedAt = new Date().toISOString().slice(0, 10);
    target.updatedAtMs = Date.now();
    this.saveTripRecords(records);
    this.scheduleDriveSync();
  },

  // ============================================================
  // Googleドライブ同期連携（appDataFolder・スクショ＆記録＆持ち物）
  // ============================================================
  _driveSyncTimer: null,

  extractTripHash(actualCostKey) {
    return String(actualCostKey || '').replace(/^koharu_actual_cost_/, '');
  },

  getCurrentDestKey() {
    const destText = (this.state.inputs && this.state.inputs.destination)
      || document.getElementById('destination')?.value
      || '';
    return this.resolveDestination(destText) || '';
  },

  getCurrentTripHash() {
    const destKey = this.getCurrentDestKey();
    const dest = destKey ? DESTINATIONS[destKey] : null;
    if (this.state.selectedHotel && dest) {
      return this.extractTripHash(this.buildActualCostKey(this.state.selectedHotel, dest));
    }
    if (this.state.lastChecklistKey) return this.extractTripHash(this.state.lastChecklistKey);
    return '';
  },

  collectLocalDriveSnapshot() {
    const actualCosts = {};
    const checklistChecked = {};
    const metaMap = this.loadActualCostMeta();
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k.startsWith(this.ACTUAL_COST_PREFIX) && k !== this.ACTUAL_COST_META_KEY) {
          const vals = this.loadActualCosts(k);
          actualCosts[k] = Object.assign({}, vals, { updatedAtMs: Number(metaMap[k]) || 0 });
        } else if (k.startsWith(this.CHECKLIST_CHECKED_PREFIX)) {
          const chkKey = k.slice(this.CHECKLIST_CHECKED_PREFIX.length);
          checklistChecked[chkKey] = this.loadChecklistChecked(chkKey);
        }
      }
    } catch (e) {}
    return {
      customChecklist: this.loadCustomChecklist(),
      deletedChecklistItems: this.loadDeletedChecklistItems(),
      tripRecords: this.loadTripRecords(),
      deletedRecordIds: this.loadDeletedRecordIds(),
      actualCosts,
      checklistChecked,
    };
  },

  applyRemoteDriveSnapshot(merged) {
    if (!merged || typeof merged !== 'object') return;
    try {
      if (Array.isArray(merged.customChecklist)) {
        localStorage.setItem(this.CUSTOM_CHECKLIST_KEY, JSON.stringify(merged.customChecklist.slice(0, 50)));
      }
      if (Array.isArray(merged.deletedChecklistItems)) {
        localStorage.setItem(this.DELETED_CHECKLIST_KEY, JSON.stringify(merged.deletedChecklistItems.slice(0, 50)));
      }
      if (Array.isArray(merged.tripRecords)) {
        localStorage.setItem(this.TRIP_RECORDS_KEY, JSON.stringify(merged.tripRecords.slice(0, 30)));
      }
      if (Array.isArray(merged.deletedRecordIds)) {
        localStorage.setItem(this.DELETED_RECORDS_KEY, JSON.stringify(merged.deletedRecordIds.slice(0, 50)));
      }
      if (merged.actualCosts && typeof merged.actualCosts === 'object') {
        const metaMap = this.loadActualCostMeta();
        Object.keys(merged.actualCosts).forEach((k) => {
          if (!k.startsWith(this.ACTUAL_COST_PREFIX) || k === this.ACTUAL_COST_META_KEY) return;
          const v = merged.actualCosts[k];
          if (!v || typeof v !== 'object') return;
          const clean = this.normalizeActualCosts(v);
          localStorage.setItem(k, JSON.stringify(clean));
          metaMap[k] = Number(v.updatedAtMs) || Date.now();
        });
        localStorage.setItem(this.ACTUAL_COST_META_KEY, JSON.stringify(metaMap));
      }
      if (merged.checklistChecked && typeof merged.checklistChecked === 'object') {
        Object.keys(merged.checklistChecked).forEach((chkKey) => {
          localStorage.setItem(this.CHECKLIST_CHECKED_PREFIX + chkKey, JSON.stringify(merged.checklistChecked[chkKey]));
        });
      }
    } catch (e) {}

    this.renderPreviousTripSuggestion();
    if (this.state.currentStep === 'history') this.renderHistoryPage();
    if (this.state.currentStep === 'confirmed' && this.state.lastChecklistKey) {
      this.renderChecklistSection(this.state.lastChecklistKey);
    }
  },

  scheduleDriveSync() {
    if (!window.KoharuDriveSync || !KoharuDriveSync.isSignedIn()) return;
    if (this._driveSyncTimer) clearTimeout(this._driveSyncTimer);
    this._driveSyncTimer = setTimeout(() => {
      this._driveSyncTimer = null;
      this.syncWithGoogleDrive();
    }, 1500);
  },

  async syncWithGoogleDrive() {
    if (!window.KoharuDriveSync || !KoharuDriveSync.isSignedIn()) return { ok: false };
    const res = await KoharuDriveSync.syncProfile(this.collectLocalDriveSnapshot());
    if (res && res.ok && res.merged) {
      this.applyRemoteDriveSnapshot(res.merged);
    }
    return res;
  },

  async connectGoogleDrive() {
    if (!window.KoharuDriveSync) return;
    const res = await KoharuDriveSync.signIn(this.collectLocalDriveSnapshot());
    if (res && res.ok) {
      if (res.synced && res.synced.merged) {
        this.applyRemoteDriveSnapshot(res.synced.merged);
      }
      if (this.state.currentStep === 'yahoo-data') {
        await this.loadDriveScreenshotsIntoSlots(false, true);
      }
      if (this.state.finalShioriData) {
        await this.refreshConfirmedScreenshotsFromDrive();
      }
    }
  },

  async refreshConfirmedScreenshotsFromDrive() {
    if (!this.state.finalShioriData) return false;
    const tripHash = this.getCurrentTripHash();
    const destKey = this.getCurrentDestKey();
    let res = { ok: false, out: null, ret: null };
    if (window.KoharuDriveSync && KoharuDriveSync.isSignedIn()) {
      res = await KoharuDriveSync.loadScreenshots(tripHash, false, destKey);
    }
    let updated = false;
    const outSrc = (res && res.ok && res.out) ? res.out : this.loadLocalScreenshotCache('out', tripHash, destKey);
    const retSrc = (res && res.ok && res.ret) ? res.ret : this.loadLocalScreenshotCache('ret', tripHash, destKey);

    if (res && res.ok && res.out) await this.saveLocalScreenshotCache('out', res.out, tripHash, destKey);
    if (res && res.ok && res.ret) await this.saveLocalScreenshotCache('ret', res.ret, tripHash, destKey);

    this.state.finalShioriData.img1Src = outSrc || '';
    this.state.finalShioriData.img3Src = retSrc || '';

    if (outSrc) {
      this.applySlotImageDataUrl(1, outSrc);
      updated = true;
    }
    if (retSrc) {
      this.applySlotImageDataUrl(3, retSrc);
      updated = true;
    }

    // 確定画面の左右ルート画像欄を即時差し替え（目安テキストは出さない）
    const updatePcCol = (colId, imgId, label, src) => {
      const col = document.getElementById(colId);
      if (!col || !src) return;
      col.innerHTML = `<div id="${imgId}" style="background:#f9f9f9; padding: 10px; border-radius: 8px; border: 1px solid #eee; break-inside: avoid; page-break-inside: avoid;"><h5 style="margin:0 0 10px 0; text-align:center; color:#555;"><span class="ph">🚄 ${label}</span><span class="ph">（実際の検索結果）</span></h5><img src="${src}" style="width: 100%; display: block; border-radius: 4px; border: 1px solid #ddd;"></div>`;
    };
    if (outSrc) updatePcCol('route-column-outbound', 'route-image-outbound', '行きの乗換経路', outSrc);
    if (retSrc) updatePcCol('route-column-return', 'route-image-return', '帰りの乗換経路', retSrc);

    // 開いている当日しおりタブを保ったまま再描画（連携状態ボタンの変化も反映）
    const mds = document.getElementById('mobile-day-shiori');
    const activeTabBtn = mds ? mds.querySelector('.mds-tab-btn.is-active') : null;
    const activeTab = activeTabBtn ? activeTabBtn.dataset.mdsTab : 'day1';
    this.renderMobileDayShiori(this.state.finalShioriData);
    this.switchMobileDayTab(activeTab);
    this.updatePrintScreenshotsLayout();
    return updated;
  },

  async initDriveSyncOnLoad() {
    if (!window.KoharuDriveSync) return;
    KoharuDriveSync.preload();
    const res = await KoharuDriveSync.tryRestoreSession(this.collectLocalDriveSnapshot());
    if (res && res.ok && res.synced && res.synced.merged) {
      this.applyRemoteDriveSnapshot(res.synced.merged);
    }
  },

  bindDriveSyncUI() {
    if (!window.KoharuDriveSync) return;
    const bindClick = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', fn);
    };
    bindClick('btn-drive-connect', () => this.connectGoogleDrive());
    bindClick('btn-drive-sync-now', () => this.syncWithGoogleDrive());
    bindClick('btn-drive-signout', () => KoharuDriveSync.signOut());
    bindClick('btn-history-drive-connect', () => this.connectGoogleDrive());
    bindClick('btn-history-drive-sync', () => this.syncWithGoogleDrive());
    bindClick('btn-yahoo-drive-connect', () => this.connectGoogleDrive());
    bindClick('btn-yahoo-drive-load', () => this.loadDriveScreenshotsIntoSlots(false, false));

    KoharuDriveSync.onStatusChange((st) => this.updateDriveSyncUI(st));
  },

  updateDriveSyncUI(st) {
    const signedIn = window.KoharuDriveSync && KoharuDriveSync.isSignedIn();
    const syncTime = (st && st.lastSyncAt) ? KoharuDriveSync.formatSyncTime(st.lastSyncAt) : '';
    let label = '未連携（端末内に自動保存）';
    if (st && st.state === 'syncing') {
      label = '同期中…';
    } else if (signedIn && st && st.state === 'reauth') {
      label = `再連携が必要${st.email ? '（' + st.email + '）' : ''}`;
    } else if (signedIn && st && st.state === 'offline') {
      label = 'オフライン（端末内に保存）';
    } else if (signedIn) {
      label = `連携中${st && st.email ? '（' + st.email + '）' : ''}`;
    }

    ['drive-sync-state', 'history-drive-state'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.textContent = label;
    });

    // 右側ボタンの下に出す同期時刻・ステータス（重複表示を1行に統一）
    let rightMeta = '';
    if (st && st.state === 'syncing') {
      rightMeta = '同期中…';
    } else if (st && st.state === 'synced' && syncTime) {
      rightMeta = `同期済み ${syncTime}`;
    } else if (signedIn && st && st.state === 'signed-in' && syncTime) {
      rightMeta = `最終同期 ${syncTime}`;
    } else if (st && st.message) {
      rightMeta = st.message;
    } else if (signedIn && syncTime) {
      rightMeta = `最終同期 ${syncTime}`;
    }

    ['drive-sync-message', 'history-drive-message'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (rightMeta) {
        el.textContent = rightMeta;
        el.hidden = false;
      } else {
        el.textContent = '';
        el.hidden = true;
      }
    });

    const toggle = (id, show) => {
      const el = document.getElementById(id);
      if (el) el.hidden = !show;
    };
    const needReauth = signedIn && st && st.state === 'reauth';
    toggle('btn-drive-connect', !signedIn || needReauth);
    toggle('btn-drive-sync-now', signedIn && !needReauth);
    toggle('btn-drive-signout', signedIn);
    toggle('btn-history-drive-connect', !signedIn || needReauth);
    toggle('btn-history-drive-sync', signedIn && !needReauth);
    toggle('btn-yahoo-drive-connect', !signedIn || needReauth);
    toggle('btn-yahoo-drive-load', signedIn && !needReauth);

    const connectBtn = document.getElementById('btn-drive-connect');
    if (connectBtn) connectBtn.textContent = needReauth ? '再連携する' : 'Googleドライブと連携する';
    const histConnectBtn = document.getElementById('btn-history-drive-connect');
    if (histConnectBtn) histConnectBtn.textContent = needReauth ? '再連携する' : '連携する';

    const yahooStatus = document.getElementById('yahoo-drive-status');
    if (yahooStatus) {
      if (signedIn && !needReauth) {
        if (!yahooStatus.dataset.customMsg) {
          yahooStatus.textContent = 'Googleドライブ連携中：添付したスクショは自動で保存され、パソコン・スマホ間で共有されます。';
        }
      } else if (st && st.state === 'not-configured') {
        yahooStatus.textContent = 'Googleドライブ連携は初期設定待ちです。現在は端末内でスクショを貼り付けて使えます。';
      } else if (needReauth) {
        yahooStatus.textContent = 'ログイン期限が切れました。「Googleドライブと連携する」で再連携してください。';
      } else {
        yahooStatus.textContent = 'Googleドライブ連携をオンにすると、スマホで貼ったスクショが自動で届きます。';
      }
    }
  },

  setYahooDriveStatus(text) {
    const el = document.getElementById('yahoo-drive-status');
    if (!el) return;
    el.textContent = text;
    el.dataset.customMsg = text ? '1' : '';
  },

  applySlotImageDataUrl(index, dataUrl) {
    const slotBox = document.getElementById(`slot-container-${index}`);
    const preview = document.getElementById(`preview-${index}`);
    const content = document.getElementById(`slot-content-${index}`);
    const deleteBtn = document.getElementById(`delete-${index}`);
    if (!preview || !content || !deleteBtn) return;
    preview.src = dataUrl;
    preview.style.display = 'block';
    content.style.display = 'none';
    deleteBtn.style.display = 'block';
    if (slotBox) slotBox.classList.add('has-image');
    this.updatePrintScreenshotsLayout();
  },

  // ============================================================
  // Yahoo!乗換スクショからの時刻自動読み取り（ブラウザ内 Tesseract.js）
  // サーバー送信なし。読み取れないときは推測値を入れず手入力を促す。
  // ============================================================
  OCR_CDN_URL: 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
  _ocrScriptPromise: null,
  _ocrWorkerPromise: null,

  setOcrTimeStatus(index, text, kind, subText = '') {
    const id = index === 1 ? 'ocr-status-arrival' : (index === 3 ? 'ocr-status-departure' : '');
    if (!id) return;
    const el = document.getElementById(id);
    if (!el) return;
    el.className = 'ocr-time-status' + (kind ? ` is-${kind}` : '');
    if (!text) {
      el.innerHTML = '';
      el.hidden = true;
      return;
    }
    el.innerHTML = `<span class="ocr-time-main">${this.escapeHtml(text)}</span>`
      + (subText ? `<span class="ocr-time-sub">${this.escapeHtml(subText)}</span>` : '');
    el.hidden = false;
  },

  loadTesseractScript() {
    if (window.Tesseract && typeof window.Tesseract.createWorker === 'function') {
      return Promise.resolve();
    }
    if (this._ocrScriptPromise) return this._ocrScriptPromise;
    const src = window.__KOHARU_OCR_CDN__ || this.OCR_CDN_URL;
    this._ocrScriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        this._ocrScriptPromise = null;
        reject(new Error('ocr-script-load-failed'));
      };
      document.head.appendChild(s);
    });
    return this._ocrScriptPromise;
  },

  async getOcrWorker() {
    if (this._ocrWorkerPromise) return this._ocrWorkerPromise;
    this._ocrWorkerPromise = (async () => {
      await this.loadTesseractScript();
      const opts = window.__KOHARU_OCR_WORKER_OPTS__ || {};
      const worker = await window.Tesseract.createWorker('eng', 1, opts);
      if (typeof worker.setParameters === 'function') {
        await worker.setParameters({
          tessedit_char_whitelist: '0123456789:',
          preserve_interword_spaces: '1',
        });
      }
      return worker;
    })().catch((err) => {
      this._ocrWorkerPromise = null;
      throw err;
    });
    return this._ocrWorkerPromise;
  },

  preprocessOcrStrip(dataUrl, mode = 'left') {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) { resolve({ dataUrl, height: 1 }); return; }

        let sx = 0, sy = 0, sw = w, sh = h;
        if (mode === 'left') {
          sw = Math.max(1, Math.round(w * 0.26));
        } else if (mode === 'top') {
          sh = Math.max(1, Math.round(h * 0.28));
        }

        const targetScale = mode === 'left'
          ? Math.min(3, Math.max(1, Math.ceil(420 / sw)))
          : Math.min(2, Math.max(1, Math.ceil(800 / sw)));
        const cw = Math.max(1, Math.round(sw * targetScale));
        const ch = Math.max(1, Math.round(sh * targetScale));

        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);

        const imageData = ctx.getImageData(0, 0, cw, ch);
        const d = imageData.data;

        // 平均輝度でダークモード判定
        let sum = 0;
        const step = Math.max(4, Math.floor((d.length / 4) / 2000) * 4);
        let cnt = 0;
        for (let i = 0; i < d.length; i += step) {
          sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          cnt++;
        }
        const avgLum = cnt ? sum / cnt : 255;
        const invert = avgLum < 110;

        for (let i = 0; i < d.length; i += 4) {
          let r = d[i], g = d[i + 1], b = d[i + 2];
          // 青・赤の時刻文字もくっきり黒くするため最小チャンネルを重視
          let lum = Math.min(0.299 * r + 0.587 * g + 0.114 * b, r * 0.5 + g * 0.5, g * 0.6 + b * 0.4);
          if (invert) lum = 255 - (0.299 * r + 0.587 * g + 0.114 * b);
          // コントラスト強調（背景を白へ飛ばし文字を濃くする）
          const stretched = lum > 185 ? 255 : Math.max(0, Math.min(255, (lum - 95) * 2.5));
          d[i] = d[i + 1] = d[i + 2] = stretched;
        }
        ctx.putImageData(imageData, 0, 0);
        resolve({ dataUrl: canvas.toDataURL('image/png'), height: ch });
      };
      img.onerror = () => resolve({ dataUrl, height: 1 });
      img.src = dataUrl;
    });
  },

  extractTimesFromOcrResult(ocrData, imgHeight) {
    const normalize = (h, m) => {
      const hh = Number(h);
      const mm = Number(m);
      if (!Number.isInteger(hh) || !Number.isInteger(mm)) return null;
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
      return {
        text: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
        min: hh * 60 + mm,
      };
    };

    const items = [];
    const lines = (ocrData && Array.isArray(ocrData.lines)) ? ocrData.lines : [];
    lines.forEach((line) => {
      const txt = String(line.text || '');
      const y = line.bbox ? (line.bbox.y0 + line.bbox.y1) / 2 : 0;
      const yRatio = imgHeight > 0 ? y / imgHeight : 0.5;
      const re = /(?<!\d)([0-2]?\d)\s*:\s*([0-5]\d)(?!\d)/g;
      let m;
      while ((m = re.exec(txt)) !== null) {
        const norm = normalize(m[1], m[2]);
        if (norm) items.push({ text: norm.text, min: norm.min, yRatio });
      }
    });

    if (items.length === 0 && ocrData && ocrData.text) {
      const re = /(?<!\d)([0-2]?\d)\s*:\s*([0-5]\d)(?!\d)/g;
      let m;
      while ((m = re.exec(String(ocrData.text))) !== null) {
        const norm = normalize(m[1], m[2]);
        if (norm) items.push({ text: norm.text, min: norm.min, yRatio: 0.5 });
      }
    }

    // 上端のOS時計・下端の撮影時刻など、時系列に矛盾する極端な値を除外
    if (items.length >= 2) {
      if (items[0].yRatio < 0.06 && items[0].min > items[1].min + 120) {
        items.shift();
      }
    }
    if (items.length >= 2) {
      const last = items[items.length - 1];
      const prev = items[items.length - 2];
      if (last.yRatio > 0.94 && last.min < prev.min - 120) {
        items.pop();
      }
    }
    return items;
  },

  async extractTimeFromYahooScreenshot(dataUrl, slot) {
    if (!dataUrl || (slot !== 'out' && slot !== 'ret')) return null;
    const cropped = await this.autoCropBlackMargins(dataUrl);
    const worker = await this.getOcrWorker();

    for (const mode of ['left', 'top']) {
      const strip = await this.preprocessOcrStrip(cropped, mode);
      const res = await worker.recognize(strip.dataUrl);
      const times = this.extractTimesFromOcrResult(res && res.data, strip.height);
      if (times.length > 0) {
        return slot === 'out' ? times[times.length - 1].text : times[0].text;
      }
    }
    return null;
  },

  async autoFillTimeFromScreenshot(index, dataUrl, onlyIfEmpty = false) {
    const slot = index === 1 ? 'out' : (index === 3 ? 'ret' : null);
    if (!slot || !dataUrl) return null;
    const inputId = slot === 'out' ? 'hakodate-arrival-time' : 'hakodate-departure-time';
    const inputEl = document.getElementById(inputId);
    if (!inputEl) return null;
    if (onlyIfEmpty && inputEl.value.trim()) return null;

    this.setOcrTimeStatus(index, '🔍 時刻を読み取っています…', 'loading');
    try {
      const found = await this.extractTimeFromYahooScreenshot(dataUrl, slot);
      if (found) {
        inputEl.value = found;
        inputEl.classList.remove('input-missing');
        if (this.validateYahooData().ok) this.clearYahooDataError();
        this.setOcrTimeStatus(index, `✅ 「${found}」を自動入力しました`, 'ok', '（違っていれば手で直せます）');
        return found;
      }
      this.setOcrTimeStatus(index, '※ 自動読取できませんでした', 'warn', '上の画像を見て入力してください');
      return null;
    } catch (e) {
      this.setOcrTimeStatus(index, '※ 自動読取を利用できませんでした', 'warn', '上の画像を見て入力してください');
      return null;
    }
  },

  LOCAL_IMG_CACHE_OUT: 'koharu_img_cache_out',
  LOCAL_IMG_CACHE_RET: 'koharu_img_cache_ret',

  getLocalScreenshotCacheKey(slot) {
    if (slot === 'out') return this.LOCAL_IMG_CACHE_OUT;
    if (slot === 'ret') return this.LOCAL_IMG_CACHE_RET;
    return '';
  },

  async saveLocalScreenshotCache(slot, dataUrl, tripHash, destKey = '') {
    const key = this.getLocalScreenshotCacheKey(slot);
    if (!key || !dataUrl || typeof dataUrl !== 'string') return;
    let finalUrl = dataUrl;
    if (!finalUrl.startsWith('data:image/jpeg') && window.KoharuDriveSync && typeof KoharuDriveSync.compressScreenshot === 'function') {
      try {
        const compressed = await KoharuDriveSync.compressScreenshot(finalUrl, 1280, 0.82);
        if (compressed) finalUrl = compressed;
      } catch (e) {}
    }
    try {
      localStorage.setItem(key, JSON.stringify({
        tripHash: tripHash || '',
        destKey: destKey || '',
        dataUrl: finalUrl,
        updatedAt: Date.now(),
      }));
    } catch (e) {}
  },

  loadLocalScreenshotCache(slot, tripHash, destKey = '') {
    const key = this.getLocalScreenshotCacheKey(slot);
    if (!key) return '';
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return '';
      const obj = JSON.parse(raw);
      if (!obj || typeof obj.dataUrl !== 'string' || !obj.dataUrl.startsWith('data:image/')) {
        return '';
      }
      if (tripHash) {
        return obj.tripHash === tripHash ? obj.dataUrl : '';
      }
      if (destKey) {
        return obj.destKey === destKey ? obj.dataUrl : '';
      }
      return '';
    } catch (e) {}
    return '';
  },

  clearLocalScreenshotCache(slot) {
    const key = this.getLocalScreenshotCacheKey(slot);
    if (!key) return;
    try {
      localStorage.removeItem(key);
    } catch (e) {}
  },

  clearScreenshotSlotsUI() {
    [1, 3].forEach((index) => {
      const slotBox = document.getElementById(`slot-container-${index}`);
      const preview = document.getElementById(`preview-${index}`);
      const content = document.getElementById(`slot-content-${index}`);
      const deleteBtn = document.getElementById(`delete-${index}`);
      const input = document.getElementById(`upload-${index}`);
      if (preview) {
        preview.src = '';
        preview.style.display = 'none';
      }
      if (content) content.style.display = 'block';
      if (deleteBtn) deleteBtn.style.display = 'none';
      if (slotBox) slotBox.classList.remove('has-image');
      if (input) input.value = '';
      if (typeof this.setOcrTimeStatus === 'function') this.setOcrTimeStatus(index, '', '');
    });
    const arrEl = document.getElementById('hakodate-arrival-time');
    const depEl = document.getElementById('hakodate-departure-time');
    if (arrEl) arrEl.value = '';
    if (depEl) depEl.value = '';
    this.updatePrintScreenshotsLayout();
  },

  async onScreenshotChanged(index, dataUrl) {
    const slot = index === 1 ? 'out' : (index === 3 ? 'ret' : null);
    if (!slot) return;
    const cropped = await this.autoCropBlackMargins(dataUrl);
    const tripHash = this.getCurrentTripHash();
    const destKey = this.getCurrentDestKey();
    await this.saveLocalScreenshotCache(slot, cropped, tripHash, destKey);
    if (!window.KoharuDriveSync || !KoharuDriveSync.isSignedIn()) return;
    this.setYahooDriveStatus(`☁️ ${slot === 'out' ? '行き' : '帰り'}のスクショをGoogleドライブへ保存中…`);
    const res = await KoharuDriveSync.saveScreenshot(slot, cropped, tripHash, destKey);
    if (res && res.ok) {
      this.setYahooDriveStatus(`☁️ ${slot === 'out' ? '行き' : '帰り'}のスクショをGoogleドライブへ保存しました`);
    } else {
      this.setYahooDriveStatus('スクショのクラウド保存ができませんでした。もう一度お試しください。');
    }
  },

  async onScreenshotCleared(index) {
    const slot = index === 1 ? 'out' : (index === 3 ? 'ret' : null);
    if (!slot) return;
    this.clearLocalScreenshotCache(slot);
    if (!window.KoharuDriveSync || !KoharuDriveSync.isSignedIn()) return;
    await KoharuDriveSync.deleteScreenshot(slot, this.getCurrentTripHash(), this.getCurrentDestKey());
    this.setYahooDriveStatus(`Googleドライブから${slot === 'out' ? '行き' : '帰り'}のスクショを削除しました`);
  },

  async loadDriveScreenshotsIntoSlots(fallbackToDraft = false, silentIfEmpty = false) {
    if (!window.KoharuDriveSync || !KoharuDriveSync.isSignedIn()) return false;
    const tripHash = this.getCurrentTripHash();
    const destKey = this.getCurrentDestKey();
    const res = await KoharuDriveSync.loadScreenshots(tripHash, fallbackToDraft, destKey);
    if (!res || !res.ok) {
      if (!silentIfEmpty) this.setYahooDriveStatus('Googleドライブからスクショを読み込めませんでした。');
      return false;
    }
    let count = 0;
    if (res.out) {
      this.applySlotImageDataUrl(1, res.out);
      await this.saveLocalScreenshotCache('out', res.out, tripHash, destKey);
      this.autoFillTimeFromScreenshot(1, res.out, true);
      count++;
    }
    if (res.ret) {
      this.applySlotImageDataUrl(3, res.ret);
      await this.saveLocalScreenshotCache('ret', res.ret, tripHash, destKey);
      this.autoFillTimeFromScreenshot(3, res.ret, true);
      count++;
    }
    if (count > 0) {
      this.setYahooDriveStatus(`☁️ Googleドライブから${count}枚のスクショを読み込みました`);
      return true;
    }
    if (!silentIfEmpty) {
      this.setYahooDriveStatus('Googleドライブに保存されたスクショはまだありません。');
    }
    return false;
  },

  formatDiffText(diff) {
    if (diff > 0) return { text: `+¥${diff.toLocaleString()}`, cls: 'pts-diff-up' };
    if (diff < 0) return { text: `-¥${Math.abs(diff).toLocaleString()}`, cls: 'pts-diff-down' };
    return { text: '±¥0', cls: 'pts-diff-even' };
  },

  renderChecklistSection(key) {
    const container = document.getElementById('checklist-items-container');
    if (!container) return;
    const customItems = this.loadCustomChecklist();
    const checkedMap = this.loadChecklistChecked(key);

    const allItems = [
      ...this.DEFAULT_CHECKLIST_ITEMS.map((text) => ({ text, custom: false })),
      ...customItems.map((text) => ({ text, custom: true })),
    ];

    container.innerHTML = allItems.map((item) => {
      const checked = checkedMap[item.text] ? ' checked' : '';
      const delBtn = item.custom
        ? `<button type="button" class="checklist-custom-del no-print" data-del-item="${this.escapeHtml(item.text)}" aria-label="${this.escapeHtml(item.text)}を削除">×</button>`
        : '';
      return `
        <li>
          <label><input type="checkbox" data-item-text="${this.escapeHtml(item.text)}"${checked}><span>${this.escapeHtml(item.text)}</span></label>
          ${delBtn}
        </li>`;
    }).join('');

    container.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', () => {
        checkedMap[cb.dataset.itemText] = cb.checked;
        this.saveChecklistChecked(key, checkedMap);
      });
    });

    container.querySelectorAll('.checklist-custom-del').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.removeCustomChecklistItem(btn.dataset.delItem);
        this.renderChecklistSection(key);
        this.renderPreviousTripSuggestion();
      });
    });
  },

  bindChecklistEvents(key) {
    this.state.lastChecklistKey = key;
    this.renderChecklistSection(key);
    const input = document.getElementById('checklist-add-input');
    const btn = document.getElementById('btn-checklist-add');
    if (!input || !btn) return;
    const handleAdd = () => {
      if (this.addCustomChecklistItem(input.value)) {
        input.value = '';
        this.renderChecklistSection(key);
        this.renderPreviousTripSuggestion();
      }
    };
    btn.addEventListener('click', handleAdd);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAdd();
      }
    });
  },

  renderPreviousTripSuggestion() {
    const records = this.loadTripRecords();
    const customItems = this.loadCustomChecklist();

    const btnTop = document.getElementById('btn-open-history');
    if (btnTop) {
      btnTop.textContent = records.length > 0
        ? `📊 旅の記録・ふりかえりを見る（${records.length}件）`
        : '📊 旅の記録・ふりかえりを見る';
    }

    const box = document.getElementById('previous-trip-suggestion');
    if (!box) return;

    const latestWithActual = records.find((r) => r.actuals && this.computeActualTotal(r.actuals) != null);
    if (!latestWithActual && customItems.length === 0) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }

    const tips = [];
    let subText = '';
    let memoHtml = '';

    if (latestWithActual) {
      const est = latestWithActual.estimates || {};
      const act = latestWithActual.actuals || {};
      let estCompared = 0;
      let actCompared = 0;
      const fieldDiffs = [];

      this.ACTUAL_COST_FIELDS.forEach((f) => {
        if (act[f] != null && typeof est[f] === 'number') {
          estCompared += est[f];
          actCompared += act[f];
          fieldDiffs.push({ field: f, diff: act[f] - est[f], est: est[f], act: act[f] });
        }
      });

      const totalDiff = actCompared - estCompared;
      const totalFmt = this.formatDiffText(totalDiff);
      const dateStr = latestWithActual.departureDate ? `${latestWithActual.departureDate}・` : '';
      subText = `前回（${dateStr}${latestWithActual.destName}・${latestWithActual.hotelName}）：入力項目の概算 ¥${estCompared.toLocaleString()} → 実際 ¥${actCompared.toLocaleString()}（<span class="${totalFmt.cls}">${totalFmt.text}</span>）`;

      const significant = fieldDiffs
        .filter((d) => Math.abs(d.diff) >= 1000)
        .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
        .slice(0, 2);
      significant.forEach((d) => {
        const label = this.COST_FIELD_LABELS[d.field] || d.field;
        const fmt = this.formatDiffText(d.diff);
        tips.push(`前回は${label}が概算より <span class="${fmt.cls}">${fmt.text}</span>（¥${d.act.toLocaleString()}）でした。`);
      });

      if (latestWithActual.memo) {
        memoHtml = `<p class="pts-memo">📝 前回メモ：${this.escapeHtml(latestWithActual.memo)}</p>`;
      }
    }

    if (customItems.length > 0) {
      tips.push(`追加済みの持ち物 ${customItems.length}件 が、次回のしおりに自動で出ます。`);
    }

    box.innerHTML = `
      <p class="pts-title">💡 前回の記録からのご提案</p>
      ${subText ? `<p class="pts-sub">${subText}</p>` : ''}
      ${tips.length ? `<ul class="pts-list">${tips.map((t) => `<li>${t}</li>`).join('')}</ul>` : ''}
      ${memoHtml}
    `;
    box.hidden = false;
  },

  openHistoryPage(returnStep) {
    this.state.historyReturnStep = returnStep || 'input';
    const fromMobileDay = (returnStep === 'confirmed' && !!this.state.isMobileDayView);
    this.state.historyReturnMobileDay = fromMobileDay;
    if (fromMobileDay) {
      this.state.returnToMobileDay = true;
      this.pushMobileSubHistory();
    }
    const label = (fromMobileDay || (this.state.openedInMobileDayMode && this.state.finalShioriData))
      ? '← 当日しおりへ戻る'
      : (returnStep === 'confirmed' ? '← しおりへ戻る' : '← トップへ戻る');
    const topBtn = document.getElementById('btn-back-from-history-top');
    const botBtn = document.getElementById('btn-back-from-history');
    if (topBtn) topBtn.textContent = label;
    if (botBtn) botBtn.textContent = label;
    this.renderHistoryPage();
    this.showStep('history');
  },

  returnFromHistory() {
    if (this.state.historyReturnMobileDay && this.state.finalShioriData) {
      this.returnToMobileDayShiori();
      return;
    }
    const target = this.state.historyReturnStep || 'input';
    if (target === 'confirmed') {
      if (this.state.lastChecklistKey) {
        this.renderChecklistSection(this.state.lastChecklistKey);
      }
      this.refreshConfirmedCostMatrix();
    }
    this.showStep(target);
  },

  updateMobileReturnUI() {
    const hasShiori = !!this.state.finalShioriData;
    const inMobileSession = hasShiori && (
      !!this.state.openedInMobileDayMode
      || !!this.state.isMobileDayView
      || !!this.state.returnToMobileDay
    );
    document.body.classList.toggle('mobile-day-session', inMobileSession);

    const showingMobileDay = this.state.currentStep === 'confirmed' && !!this.state.isMobileDayView;
    const showBanner = hasShiori && !showingMobileDay && (
      !!this.state.openedInMobileDayMode || !!this.state.returnToMobileDay
    );
    const banner = document.getElementById('mobile-shiori-return-banner');
    if (banner) banner.hidden = !showBanner;
    document.body.classList.toggle('has-mobile-return-banner', showBanner);
  },

  pushMobileSubHistory() {
    if (this._inMobileSubHistory) return;
    try {
      window.history.pushState({ koharuSub: true }, '', window.location.href);
      this._inMobileSubHistory = true;
    } catch (e) {}
  },

  returnToMobileDayShiori(fromPopstate = false) {
    if (!this.state.finalShioriData) return;
    if (this.state.currentStep === 'history') {
      if (this.state.lastChecklistKey) {
        this.renderChecklistSection(this.state.lastChecklistKey);
      }
      this.refreshConfirmedCostMatrix();
    }
    this.state.returnToMobileDay = false;
    this.state.historyReturnMobileDay = false;
    this.showStep('confirmed');
    this.setMobileDayView(true);
    if (!fromPopstate && this._inMobileSubHistory) {
      try {
        window.history.replaceState({ koharuMobileDay: true }, '', window.location.href);
      } catch (e) {}
      this._inMobileSubHistory = false;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  renderHistorySummaryOnly() {
    const records = this.loadTripRecords();
    const summaryEl = document.getElementById('history-summary-area');
    if (!summaryEl) return;
    const stats = {};
    this.ACTUAL_COST_FIELDS.forEach((f) => { stats[f] = { estSum: 0, actSum: 0, count: 0 }; });
    let totalEstSum = 0;
    let totalActSum = 0;
    let totalCount = 0;

    records.forEach((r) => {
      const est = r.estimates || {};
      const act = r.actuals || {};
      let rowEst = 0;
      let rowAct = 0;
      let hasAny = false;
      this.ACTUAL_COST_FIELDS.forEach((f) => {
        if (act[f] != null && typeof est[f] === 'number') {
          stats[f].estSum += est[f];
          stats[f].actSum += act[f];
          stats[f].count += 1;
          rowEst += est[f];
          rowAct += act[f];
          hasAny = true;
        }
      });
      if (hasAny) {
        totalEstSum += rowEst;
        totalActSum += rowAct;
        totalCount += 1;
      }
    });

    if (totalCount === 0) {
      summaryEl.innerHTML = `
        <div class="history-card">
          <h3>📈 概算と実際の傾向</h3>
          <p class="history-empty">上の3日分マトリックスや、しおり画面で「実際の金額」を入れると、ここに次回予算の目安が出ます。</p>
        </div>`;
    } else {
      const rowsHtml = this.ACTUAL_COST_FIELDS
        .filter((f) => stats[f].count > 0)
        .map((f) => {
          const avgEst = Math.round(stats[f].estSum / stats[f].count);
          const avgAct = Math.round(stats[f].actSum / stats[f].count);
          const diffFmt = this.formatDiffText(avgAct - avgEst);
          return `
            <div class="history-diff-row">
              <span class="history-diff-label">${this.escapeHtml(this.COST_FIELD_LABELS[f])}（${stats[f].count}回）</span>
              <span class="history-diff-nums">¥${avgEst.toLocaleString()} → ¥${avgAct.toLocaleString()}（<span class="${diffFmt.cls}">${diffFmt.text}</span>）</span>
            </div>`;
        }).join('');

      const avgTotalEst = Math.round(totalEstSum / totalCount);
      const avgTotalAct = Math.round(totalActSum / totalCount);
      const totalFmt = this.formatDiffText(avgTotalAct - avgTotalEst);

      summaryEl.innerHTML = `
        <div class="history-card">
          <h3>📈 概算と実際の傾向（${totalCount}回分の平均）</h3>
          <div class="history-diff-list">
            ${rowsHtml}
            <div class="history-diff-row is-total">
              <span class="history-diff-label">入力項目の平均合計</span>
              <span class="history-diff-nums">¥${avgTotalEst.toLocaleString()} → ¥${avgTotalAct.toLocaleString()}（<span class="${totalFmt.cls}">${totalFmt.text}</span>）</span>
            </div>
          </div>
        </div>`;
    }
  },

  renderHistoryPage() {
    const records = this.loadTripRecords();
    const customItems = this.loadCustomChecklist();

    // 0. 今回の旅の3日分金額入力カード（確定しおり／スマホ当日しおりから開いたとき表示）
    const currentEl = document.getElementById('history-current-trip-area');
    const curMeta = this.state.currentTripCostMeta;
    if (currentEl) {
      if (curMeta && curMeta.key) {
        const curCosts = this.loadActualCosts(curMeta.key);
        const estSum = this.ACTUAL_COST_FIELDS
          .map((f) => (curMeta.estimates && typeof curMeta.estimates[f] === 'number' ? curMeta.estimates[f] : 0))
          .reduce((a, b) => a + b, 0);
        const metaParts = [
          curMeta.departureDate || '日程未定',
          `${curMeta.destName || ''}・${curMeta.hotelName || ''}`,
          estSum > 0 ? `概算 ¥${estSum.toLocaleString()}` : '',
        ].filter(Boolean);
        currentEl.innerHTML = `
          <div class="history-card history-current-card">
            <h3>💰 今回の旅の金額を入力（3日分）</h3>
            <p class="history-current-meta">${metaParts.map((p) => `<span class="nowrap-tail">${this.escapeHtml(p)}</span>`).join(' ／ ')}</p>
            ${this.renderActualCostMatrix(curCosts, { primary: false, title: '' })}
            <div class="trip-memo-box" style="margin-top:10px;">
              <label class="trip-memo-label" for="history-current-memo">📝 今回のふりかえりメモ</label>
              <textarea id="history-current-memo" class="trip-memo-input" rows="2" maxlength="300" placeholder="例：冬はタクシーが少し高かった／駅弁が美味しかった"></textarea>
            </div>
          </div>`;
        this.bindActualCostMatrix(currentEl, curMeta.key, curMeta, {
          memoEl: document.getElementById('history-current-memo'),
          onChange: () => {
            this.renderHistorySummaryOnly();
            this.renderPreviousTripSuggestion();
          },
        });
      } else {
        currentEl.innerHTML = '';
      }
    }

    // 1. 全体考察サマリー
    this.renderHistorySummaryOnly();

    // 2. 持ち物マイリスト管理
    const checklistEl = document.getElementById('history-checklist-area');
    if (checklistEl) {
      const listHtml = customItems.length > 0
        ? `<ul class="history-custom-list">${customItems.map((item) => `
            <li>
              <span>${this.escapeHtml(item)}</span>
              <button type="button" class="checklist-custom-del" data-hist-del-item="${this.escapeHtml(item)}" aria-label="${this.escapeHtml(item)}を削除">×</button>
            </li>`).join('')}</ul>`
        : '<p class="history-empty">まだ追加された持ち物はありません。ここで追加すると次回から自動でチェックリストに出ます。</p>';

      checklistEl.innerHTML = `
        <div class="history-card">
          <h3>🎒 次回から自動で出る持ち物（${customItems.length}件）</h3>
          ${listHtml}
          <div class="checklist-add-form">
            <input type="text" id="hist-checklist-input" class="checklist-add-input" placeholder="例：折りたたみ傘・カイロ" maxlength="40">
            <button type="button" id="btn-hist-checklist-add" class="checklist-add-btn">＋ 追加</button>
          </div>
        </div>`;

      const addInput = document.getElementById('hist-checklist-input');
      const addBtn = document.getElementById('btn-hist-checklist-add');
      const doAdd = () => {
        if (this.addCustomChecklistItem(addInput.value)) {
          addInput.value = '';
          this.renderHistoryPage();
        }
      };
      addBtn?.addEventListener('click', doAdd);
      addInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); doAdd(); }
      });
      checklistEl.querySelectorAll('[data-hist-del-item]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.removeCustomChecklistItem(btn.dataset.histDelItem);
          this.renderHistoryPage();
        });
      });
    }

    // 3. 旅のデータベース一覧
    const recordsEl = document.getElementById('history-records-area');
    if (recordsEl) {
      if (records.length === 0) {
        recordsEl.innerHTML = `
          <div class="history-card">
            <h3>🗂️ 保存された旅の記録（0件）</h3>
            <p class="history-empty">まだ記録がありません。確定したしおり画面で「実際の金額」や「ふりかえりメモ」を入れると自動保存されます（Googleドライブ連携でスマホ・PC共有）。</p>
          </div>`;
      } else {
        const cardsHtml = records.map((r) => {
          const est = r.estimates || {};
          const act = r.actuals || {};
          const metaParts = [
            r.departureDate || '日程未定',
            r.luggagePattern ? `荷物${r.luggagePattern}` : '',
            r.updatedAt ? `更新 ${r.updatedAt}` : '',
          ].filter(Boolean);
          const buildDiffRowsHtml = (estObj, actObj) => this.ACTUAL_COST_FIELDS
            .filter((f) => actObj && actObj[f] != null)
            .map((f) => {
              const eVal = estObj && typeof estObj[f] === 'number' ? estObj[f] : null;
              const diffHtml = eVal != null
                ? `（<span class="${this.formatDiffText(actObj[f] - eVal).cls}">${this.formatDiffText(actObj[f] - eVal).text}</span>）`
                : '';
              return `<div class="history-diff-row">
                <span class="history-diff-label">${this.escapeHtml(this.COST_FIELD_LABELS[f])}</span>
                <span class="history-diff-nums">${eVal != null ? `¥${eVal.toLocaleString()} → ` : ''}¥${actObj[f].toLocaleString()}${diffHtml}</span>
              </div>`;
            }).join('');
          const itemRows = buildDiffRowsHtml(est, act);
          const storedCosts = this.loadActualCosts(r.id);

          return `
            <div class="history-record-card" data-record-id="${this.escapeHtml(r.id)}">
              <div class="history-record-head">
                <div>
                  <div class="history-record-title">${this.escapeHtml(r.destName || '')}・${this.escapeHtml(r.hotelName || '')}</div>
                  <div class="history-record-meta">${this.escapeHtml(metaParts.join(' / '))}</div>
                </div>
                <button type="button" class="history-record-del" data-del-record="${this.escapeHtml(r.id)}">削除</button>
              </div>
              <div class="history-diff-list" data-record-diffs="${this.escapeHtml(r.id)}"${itemRows ? '' : ' hidden'}>${itemRows}</div>
              <details class="history-matrix-details">
                <summary>💰 3日分の金額を入力・編集</summary>
                ${this.renderActualCostMatrix(storedCosts, { primary: false, title: '' })}
              </details>
              <textarea class="trip-memo-input" rows="2" maxlength="300" data-memo-record="${this.escapeHtml(r.id)}" placeholder="ふりかえりメモ（次回の旅へ残す）" style="margin-top:8px;">${this.escapeHtml(r.memo || '')}</textarea>
            </div>`;
        }).join('');

        recordsEl.innerHTML = `
          <div class="history-card">
            <h3>🗂️ 保存された旅の記録（${records.length}件）</h3>
            ${cardsHtml}
          </div>`;

        records.forEach((r) => {
          const cardEl = recordsEl.querySelector(`.history-record-card[data-record-id="${CSS.escape ? CSS.escape(r.id) : r.id}"]`);
          const memoEl = cardEl ? cardEl.querySelector('[data-memo-record]') : null;
          if (!cardEl) return;
          this.bindActualCostMatrix(cardEl, r.id, {
            destName: r.destName || '',
            hotelName: r.hotelName || '',
            departureDate: r.departureDate || '',
            luggagePattern: r.luggagePattern || 'A',
            estimates: { ...(r.estimates || {}) },
          }, {
            memoEl,
            skipMemoBind: true,
            onChange: (vals) => {
              const diffBox = cardEl.querySelector('[data-record-diffs]');
              if (diffBox) {
                const html = this.ACTUAL_COST_FIELDS
                  .filter((f) => vals[f] != null)
                  .map((f) => {
                    const eVal = r.estimates && typeof r.estimates[f] === 'number' ? r.estimates[f] : null;
                    const diffHtml = eVal != null
                      ? `（<span class="${this.formatDiffText(vals[f] - eVal).cls}">${this.formatDiffText(vals[f] - eVal).text}</span>）`
                      : '';
                    return `<div class="history-diff-row">
                      <span class="history-diff-label">${this.escapeHtml(this.COST_FIELD_LABELS[f])}</span>
                      <span class="history-diff-nums">${eVal != null ? `¥${eVal.toLocaleString()} → ` : ''}¥${vals[f].toLocaleString()}${diffHtml}</span>
                    </div>`;
                  }).join('');
                diffBox.innerHTML = html;
                diffBox.hidden = !html;
              }
              this.renderHistorySummaryOnly();
              this.renderPreviousTripSuggestion();
            },
          });
        });

        recordsEl.querySelectorAll('[data-del-record]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.deleteTripRecord(btn.dataset.delRecord);
            this.renderHistoryPage();
          });
        });
        recordsEl.querySelectorAll('[data-memo-record]').forEach((ta) => {
          ta.addEventListener('input', () => {
            this.updateTripRecordMemo(ta.dataset.memoRecord, ta.value);
          });
        });
      }
    }
  },

  getGoogleMapsUrl(query) {
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(query);
  },

  getGoogleSearchUrl(query) {
    return 'https://www.google.com/search?q=' + encodeURIComponent(query);
  },

  getTabelogUrl(name, area) {
    if (typeof getTabelogSearchUrl === 'function') {
      return getTabelogSearchUrl(name, area);
    }
    const query = area ? `${name} ${area}` : name;
    return 'https://tabelog.com/rst/rstsearch/?sw=' + encodeURIComponent(query);
  },

  formatDayDateLabel(departureDateStr, offsetDays) {
    if (!departureDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(departureDateStr)) return '';
    const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
    const d = new Date(`${departureDateStr}T00:00:00`);
    if (Number.isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + offsetDays);
    return `${d.getMonth() + 1}/${d.getDate()}(${weekdays[d.getDay()]})`;
  },

  enrichEventsWithLinks(events, hotel, dest) {
    const allRestaurants = [
      ...(dest.restaurants?.dinner || []),
      ...(dest.restaurants?.lunch || []),
      ...(dest.restaurants?.snack || []),
    ];

    events.forEach((event) => {
      event.links = [];
      if (event.type === 'transfer') return;

      if (event.type === 'sightseeing' || event.type === 'spot') {
        const spotData = (dest.spots || []).find((s) => s.name === event.title);
        if (spotData) {
          event.mapsUrl = this.getGoogleMapsUrl(`${dest.name} ${spotData.name}`);
          const infoUrl = spotData.officialUrl || this.getGoogleSearchUrl(`${dest.name} ${spotData.name}`);
          event.links.push({ kind: 'map', icon: '📍', label: 'Googleマップ', url: event.mapsUrl });
          event.links.push({ kind: 'info', icon: '🔍', label: 'スポット情報', url: infoUrl });
        }
      } else if (event.type === 'hotel' && event.title.includes(hotel.name)) {
        event.mapsUrl = this.getGoogleMapsUrl(`${dest.name} ${hotel.name}`);
        const hotelUrl = hotel.customUrl || hotel.officialUrl || this.getGoogleSearchUrl(`${dest.name} ${hotel.name}`);
        event.links.push({ kind: 'map', icon: '📍', label: 'Googleマップ', url: event.mapsUrl });
        event.links.push({ kind: 'hotel', icon: '🏨', label: '宿の情報', url: hotelUrl });
      } else if (event.type === 'food') {
        if (/ホテルで(朝食|夕食)|周辺(カフェ|レストラン)?で/.test(event.title)) return;

        if (Array.isArray(event.dinnerCandidates) && event.dinnerCandidates.length > 0) {
          const marks = ['①', '②', '③'];
          event.dinnerCandidates.forEach((r, idx) => {
            if (!r || !r.name) return;
            const mark = marks[idx] || `${idx + 1}`;
            const mapUrl = this.getGoogleMapsUrl(`${dest.name} ${r.name}`);
            const foodUrl = r.tabelogUrl || this.getTabelogUrl(r.name, r.area || dest.name);
            if (idx === 0) event.mapsUrl = mapUrl;
            event.links.push({ kind: 'map', icon: '📍', label: `${mark} 地図`, url: mapUrl });
            event.links.push({ kind: 'food', icon: '🍽️', label: `${mark} お店紹介`, url: foodUrl });
          });
          return;
        }

        const name = event.title
          .replace(/^夕食：/, '')
          .replace(/^昼食：/, '')
          .replace(/^食べ歩き：/, '')
          .trim();
        const r = allRestaurants.find((d) => d && d.name && name.includes(d.name));
        if (r) {
          event.mapsUrl = this.getGoogleMapsUrl(`${dest.name} ${r.name}`);
          const foodUrl = r.tabelogUrl || this.getTabelogUrl(r.name, r.area || dest.name);
          event.links.push({ kind: 'map', icon: '📍', label: 'Googleマップ', url: event.mapsUrl });
          event.links.push({ kind: 'food', icon: '🍽️', label: 'お店紹介', url: foodUrl });
        }
      } else if (event.type === 'transport' && !event.title.includes('自宅') && !event.title.includes('ホテルを出発')) {
        const match = event.title.match(/([^\s（(]+?(?:駅|空港))/);
        if (match) {
          const placeName = match[1].trim();
          const isAirport = placeName.includes('空港');
          event.mapsUrl = this.getGoogleMapsUrl(placeName);
          event.links.push({ kind: 'map', icon: '📍', label: isAirport ? '空港マップ' : '駅のマップ', url: event.mapsUrl });
        }
      }
    });
  },

  // HTML属性に値を埋めるためのエスケープ（出典文字列に " や < が混ざっても壊れないように）
  escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  },

  // 信頼度バッジ。色だけに頼らず文字（確定／概算／目安）と枠線で区別する（白黒印刷対応）
  renderReliabilityBadge(rl) {
    if (!rl) return '';
    const label = RELIABILITY_LABELS[rl.level];
    if (!label) return '';
    const tip = this.escapeHtml(describeReliability(rl));
    const mark = rl.caveat ? '<span class="rl-caveat-mark" aria-hidden="true">⚠</span>' : '';
    return `<span class="rl-badge ${label.className}" title="${tip}">${label.text}${mark}</span>`;
  },

  // caveat（季節運行・所要の幅など、行程を組み替える判断材料）は本文としても出す。
  // 印刷時は title 属性が読めないため、バッジのツールチップだけに頼らない
  renderReliabilityCaveat(rl) {
    if (!rl || !rl.caveat) return '';
    return `<div class="rl-caveat">※ ${this.escapeHtml(rl.caveat)}</div>`;
  },

  // 交通ルート（generateShinkansenTimeline / generateFlightTimeline の結果）を
  // しおり用に描画する。比較画面と違い、印刷して持ち歩く前提なので
  // バッジと注意書きを必ず一緒に出す
  renderRouteTimeline(route, heading) {
    if (!route || !route.timeline || !route.timeline.length) return '';
    const rows = route.timeline.map(item => {
      if (item.type === 'node') {
        // dayLabel（「（翌日）」等）は出発日からの日またぎを示す。
        // 待ち時間の分数を隠しても後続の時刻自体は翌日にまたがりうるため、
        // 利用者が「今日中に着く」と誤解しないよう時刻の直前に明示する
        const dayLabel = item.dayLabel ? `<span class="route-day-label">${item.dayLabel}</span>` : '';
        return `<div class="route-node">${dayLabel}<span class="route-time">${item.time || ''}</span><span class="route-text">${item.text}</span></div>`;
      }
      return `
        <div class="route-edge">
          <span class="route-edge-text">${item.text}</span>
          ${this.renderReliabilityBadge(item.reliability)}
          ${this.renderReliabilityCaveat(item.reliability)}
        </div>
      `;
    }).join('');

    const h = Math.floor(route.totalMins / 60);
    const m = route.totalMins % 60;
    const durText = h > 0 ? `${h}時間${m > 0 ? m + '分' : ''}` : `${m}分`;

    // 往路を反転して作った行程は、その旨をはっきり書く（利用者が裏取りの必要性を判断できるように）
    // 往路も発車時刻自体はアプリの模擬ダイヤなので、同様に本文へ明記する。
    // 印刷時は title 属性が読めないため、バッジのツールチップだけでは足りない
    const reversedNote = route.isReversedFromOutbound
      ? `<div class="rl-caveat">※ この復路は往路の所要時間を逆順に並べて算出した目安です。乗り換え・搭乗の待ち時間は実際のダイヤで変わります。</div>`
      : route.isAnchoredToArrival
        ? `<div class="rl-caveat">※ 到着時刻は入力された乗換案内の時刻です。出発時刻と途中の待ち時間は、そこからアプリの模擬ダイヤで逆算した目安です。実際の列車はえきねっと等でご確認ください。</div>`
        : `<div class="rl-caveat">※ 発着時刻はアプリの模擬ダイヤによる目安です。実際の列車はえきねっと等でご確認ください。</div>`;

    // フライト区間の所要時間が未検証のとき、この合計もその概算値を含んでいる。
    // しおりは印刷して持ち歩くものなので、合計の近くに本文として明記する
    const unverifiedFlightNote = route.hasUnverifiedFlightLeg
      ? `<div class="rl-caveat">※ ${
          route.flightPair ? `${route.flightPair.from}→${route.flightPair.to}の` : ''
        }直行便の有無・所要時間・便の時刻が未検証のため、上の合計時間は「空港到着の60分後に搭乗できた場合」の最短の目安です。実際の便の時刻によっては待ち時間が加わり、乗り継ぎになる場合は大きく変わります。航空会社の公式時刻表で必ずご確認ください。</div>`
      : '';

    return `
      <div class="route-card">
        <div class="route-card-header">
          <span>${heading}</span>
          <span class="route-card-total">所要 約${durText}</span>
        </div>
        ${unverifiedFlightNote}
        ${reversedNote}
        ${rows}
      </div>
    `;
  },

  // PC・印刷版ではアプリ生成の「目安の交通ルート（模擬ダイヤ）」は出さない。
  // 実際の Yahoo!乗換案内のスクショ画像のみを主役として表示し、未添付時は簡潔な案内だけ出す。
  renderRouteFallback(route, heading, hasImage) {
    if (hasImage) return '';
    return `<div class="route-missing-note no-print">📷 Yahoo!乗換案内のスクショを添付すると、ここに実際の乗換経路が表示されます。</div>`;
  },

  formatTitleWithMapIcon(title, escape = false) {
    const chars = Array.from(String(title == null ? '' : title));
    const esc = (s) => (escape ? this.escapeHtml(s) : s);
    if (chars.length <= 2) {
      return `<span class="nowrap-tail">${esc(chars.join(''))}<span class="map-icon">📍</span></span>`;
    }
    const head = chars.slice(0, -2).join('');
    const tail = chars.slice(-2).join('');
    return `${esc(head)}<span class="nowrap-tail">${esc(tail)}<span class="map-icon">📍</span></span>`;
  },

  renderTimeline(events) {
    let html = '<div class="timeline">';
    events.forEach(e => {
      let titleHtml = e.title;
      if (e.mapsUrl) {
        titleHtml = `<a href="${e.mapsUrl}" target="_blank" rel="noopener" class="map-link">${this.formatTitleWithMapIcon(e.title, false)}</a>`;
      }
      
      if (e.type === 'transfer') {
        html += `
          <div class="timeline-item type-transfer">
            <div class="timeline-time"></div>
            <div class="timeline-dot"></div>
            <div class="timeline-content">
              ${e.duration ? `<span class="transfer-duration">${e.duration}</span>` : ''}
              <span class="transfer-icon">${e.icon}</span>
              <span class="transfer-label">${e.title}</span>\n              ${e.cost ? ` <span class="transfer-cost" style="margin-left: 10px; color: #e67e22; font-weight: bold; font-size: 0.85em;">${e.cost}</span>` : ""}
              ${this.renderReliabilityBadge(e.reliability)}
              ${this.renderReliabilityCaveat(e.reliability)}
              ${e.detail ? `<div class="timeline-detail" style="margin-top: 5px;">${e.detail}</div>` : ''}
            </div>
          </div>
        `;
      } else {
        const linksHtml = e.links && e.links.length > 0
          ? `<div class="event-links no-print">${e.links.map((lk) => `<a href="${this.escapeHtml(lk.url)}" target="_blank" rel="noopener" class="event-link-btn event-link-${this.escapeHtml(lk.kind)}">${lk.icon} ${this.escapeHtml(lk.label)}</a>`).join('')}</div>`
          : '';
        html += `
          <div class="timeline-item type-${e.type}">
            <div class="timeline-time">${e.time || ''}</div>
            <div class="timeline-dot"></div>
            <div class="timeline-content">
              <div class="timeline-title">${titleHtml}</div>
              ${e.detail ? `<div class="timeline-detail" style="margin-top: 5px;">${e.detail}</div>` : ''}
              ${linksHtml}
            </div>
          </div>
        `;
      }
    });
    html += '</div>';
    return html;
  },

  updatePrintScreenshotsLayout() {
    const container = document.getElementById('dynamic-print-screenshots');
    if (container) {
      container.innerHTML = '';
    }
  },

  // ============================================================
  // モバイル幅だけの並べ替え
  // ============================================================
  // しおりのDOMは「PC幅・印刷」の2カラム構造（左＝タイムライン／
  // 右＝ヤフー乗換案内の画像）で組み立てる。紙面のレイアウトは
  // css の @media print（.day-section-split を table 化）が
  // この構造に依存しているため、構造そのものは変えない。
  //
  // 700px以下の画面のときだけ、次の3つを行程の外へ移して並べ替える。
  //   1. 行きの画像 → 「滞在スケジュール」見出しの直後
  //   2. 帰りの画像 → 3日目の直後
  //   3. 切符の出し方ボタン → 帰りの画像の直後
  // 画像は1組しか持たず、要素ごと移動するだけなので、
  // データ量もイベントリスナーもそのまま引き継がれる
  MOBILE_ORDER_QUERY: 'screen and (max-width: 700px)',

  // [動かす要素, 元の親（＝常に最後の子として戻す）, モバイル時の移動先]
  MOBILE_ORDER_PLACEMENTS: [
    ['route-image-outbound', 'route-column-outbound', 'mobile-slot-outbound'],
    ['route-image-return', 'route-column-return', 'mobile-slot-return'],
    ['ticket-guide-buttons', 'ticket-purchase-card', 'mobile-slot-ticket-guide'],
  ],

  // forceWide = true で、画面幅に関係なく必ず元の2カラム構造に戻す
  // （印刷の直前に使う）
  applyMobileItineraryOrder(forceWide = false) {
    let toMobile = false;
    try {
      toMobile = !forceWide && window.matchMedia(this.MOBILE_ORDER_QUERY).matches;
    } catch (e) {
      // matchMedia が使えない環境では、従来どおりの2カラム構造のままにする
      toMobile = false;
    }

    this.MOBILE_ORDER_PLACEMENTS.forEach(([elId, homeId, slotId]) => {
      const el = document.getElementById(elId);
      const target = document.getElementById(toMobile ? slotId : homeId);
      // 画像が未添付の日や、新幹線を使わない行程では要素自体が存在しない
      if (!el || !target) return;
      // 3要素とも元の親の「最後の子」なので、戻すときも appendChild でよい
      if (el.parentElement !== target) target.appendChild(el);
    });
  },

  // 画面幅の変化と、印刷の開始・終了に合わせて並べ替えを切り替える。
  // init から一度だけ呼ぶ
  bindMobileItineraryOrder() {
    const apply = () => this.applyMobileItineraryOrder();

    try {
      const mq = window.matchMedia(this.MOBILE_ORDER_QUERY);
      // addEventListener 非対応の古い実装向けに addListener も見る
      if (mq.addEventListener) mq.addEventListener('change', apply);
      else if (mq.addListener) mq.addListener(apply);
    } catch (e) {}

    // matchMedia の change が発火しない場面（iframe内での寸法変更など）が
    // あるため、resize でも見に行く。applyMobileItineraryOrder は
    // 既に正しい位置にある要素には触らないので、何度呼んでも問題ない
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(apply, 150);
    });

    // 印刷は必ず2カラム構造で行う。ブラウザのメニューから印刷された場合も
    // ここで元に戻す（beforeprint を発火しない環境があるため、
    // 画面の「印刷する」ボタン側でも同じ処理を呼んでいる）
    window.addEventListener('beforeprint', () => {
      this.setMobileDayView(false);
      this.applyMobileItineraryOrder(true);
    });
    window.addEventListener('afterprint', apply);
  },

  async generateFinalItinerary() {
    const hotel = this.state.selectedHotel;
    if (!hotel) {
      alert('宿が選択されていません。');
      this.showStep('hotels');
      return;
    }

    const destKey = this.resolveDestination(this.state.inputs.destination);
    const dest = DESTINATIONS[destKey];
    const inputs = this.state.inputs;
    
    // 乗換アプリで調べた実際の到着/出発時刻。ここが未入力のまま行程を組むと
    // 架空の時刻が実データのように印刷されてしまうため、既定値では補わない
    const yahooData = this.validateYahooData();
    if (!yahooData.ok) {
      this.showYahooDataError(yahooData.messages);
      this.showStep('yahoo-data');
      return;
    }
    this.clearYahooDataError();

    const arrInput = yahooData.arrival;
    const depInput = yahooData.departure;

    // Get images
    const img1El = document.getElementById('preview-1');
    const img3El = document.getElementById('preview-3');

    let img1Src = (img1El && img1El.style.display !== 'none' && img1El.src) ? img1El.src : null;
    let img3Src = (img3El && img3El.style.display !== 'none' && img3El.src) ? img3El.src : null;
    
    img1Src = img1Src ? await this.autoCropBlackMargins(img1Src) : null;
    img3Src = img3Src ? await this.autoCropBlackMargins(img3Src) : null;
    
    const wrapImage = (src) => {
      if (!src) return '';
      return `<div style="width: 100%; border-radius: 8px; margin-top: 10px; border: 1px solid #ddd; background: #fff;">
        <img src="${src}" style="width: 100%; max-height: 800px; object-fit: contain; display: block; border-radius: 8px;">
      </div>`;
    };

    // Build Day 1 Timeline (Local Hakodate)
    const arrParts = arrInput.split(':').map(Number);
    const arrMin = arrParts[0] * 60 + arrParts[1];
    
    let currentMin = arrMin;
    let day1Events = [];
    
    // ── 往復の交通ルートを生成する ──
    // しおりに実際の行程として描画し、区間ごとに確定/概算/目安のバッジを出す。
    // 以前は「右の経路図を参照」というプレースホルダのみで、
    // 生成済みのタイムラインはこの画面に一切出ていなかった
    const itineraryStation = this.getSelectedStationName();
    // 往路は模擬ダイヤで組んだあと、入力された到着時刻(arrInput)に終点を合わせる。
    // そうしないと同じしおりの中で1日目のタイムラインと往路カードの到着時刻が食い違う
    const outboundRoute = itineraryStation
      ? (() => {
          const picked = this.state.selectedDepartureAirport;
          const airportIdx = picked && picked.station === itineraryStation && picked.dest === dest.name ? picked.index : null;
          const cmp = compareTransportRoutes(
            itineraryStation, dest.name, inputs.departureTime || '10:00', inputs.departureDate || null, airportIdx
          );
          const route = cmp[cmp.recommended] || null;
          return route && route.time != null ? anchorRouteTimelineArrival(route, arrInput) : null;
        })()
      : null;
    // 復路は往路の反転で作る。generateShinkansenTimeline 等は「出発地→目的地」専用で、
    // 引数を入れ替えて呼ぶと分岐に当たらず既定値（255分・新千歳空港など）の
    // でたらめな行程になってしまうため
    const returnRoute = reverseRouteTimeline(outboundRoute, depInput);

    // Prepend home departure based on uploaded images
    day1Events.push({ time: '', title: '自宅・出発地を出発', type: 'transport', icon: '🏠' });
    day1Events.push({
      type: 'transfer',
      title: img1Src ? '行きの乗換経路（Yahoo!乗換案内スクショを参照）' : '行きの移動（乗換スクショ未添付）',
      icon: '🚄', duration: null,
      reliability: outboundRoute && outboundRoute.reliabilityLevel
        ? reliability(outboundRoute.reliabilityLevel, { note: '区間ごとの確からしさは右の交通ルートをご覧ください' })
        : null,
    });
    
    day1Events.push({ time: this.minToTime(currentMin), title: `${dest.cityStation || dest.station} 到着`, type: 'transport', icon: '🚉' });
    
    currentMin += 15 + (parseInt(hotel.taxiFromCityStation) || 15);
    day1Events.push({ time: this.minToTime(currentMin), title: hotel.name + ' 到着', type: 'hotel', icon: '🏨' });
    
    currentMin += 60; // rest
    // 1日目の枠（宿に着いてから夕食までの120分）に収まる見どころを選ぶ。
    // 以前は dest.spots[2] を距離に関係なく選んでいたため、網走では
    // 片道90分の知床五湖が入り、2時間の枠に往復170分＋滞在150分が詰め込まれていた。
    // 移動の見積もりは estimateMovement と同じ式にそろえる（宿からの往復）
    const d1Spot = this.pickDay1Spot(dest, hotel);
    day1Events.push({
      time: this.minToTime(currentMin),
      title: d1Spot ? d1Spot.name : '周辺を散策',
      type: 'sightseeing',
      icon: '🚶',
      // 収まる見どころが無いときだけ、その事実を添える（「行けません」とは書かない）
      detail: d1Spot ? '' : this.phrasesHtml('この時間に|往復できる|見どころが|登録されていない|ため、|宿の周りで|お過ごしください。'),
    });


    currentMin += 120;
    if (hotel.dinnerIncluded) {
      day1Events.push({ time: this.minToTime(currentMin), title: 'ホテルで夕食', type: 'food', icon: '🍽️' });
    } else {
      const d1 = dest.restaurants?.dinner?.[0];
      const d2 = dest.restaurants?.dinner?.[1];
      let title = '周辺レストランで夕食';
      let detail = '';
      let dinnerCandidates = [];
      if (d1 && d2) {
         title = `夕食：候補① ${d1.name} / 候補② ${d2.name}`;
         detail = `①${d1.genre} (予算:約${d1.budget}円) <br>②${d2.genre} (予算:約${d2.budget}円)`;
         dinnerCandidates = [d1, d2];
      } else if (d1) {
         title = `夕食：${d1.name}`;
         detail = `${d1.genre} (予算:約${d1.budget}円)`;
         dinnerCandidates = [d1];
      }
      day1Events.push({ time: this.minToTime(currentMin), title: title, type: 'food', icon: '🍽️', detail: detail, dinnerCandidates });
    };

    // Build Day 2 Timeline
    let day2Events = [];
    day2Events.push({ time: '08:00', title: hotel.breakfastIncluded ? 'ホテルで朝食' : '周辺カフェで朝食', type: 'food', icon: '🥐' });
    day2Events.push({ time: '10:00', title: 'ホテルを出発', type: 'transport', icon: '🏨' });
    day2Events.push({ time: '10:30', title: dest.spots[0]?.name || '観光スポットA', type: 'sightseeing', icon: '📸' });
    const lunch = dest.restaurants?.lunch?.[0];
    day2Events.push({ time: '12:30', title: lunch ? `昼食：${lunch.name}` : '周辺で昼食', type: 'food', icon: '🍜', detail: lunch ? lunch.description : '' });
    day2Events.push({ time: '14:30', title: dest.spots[1]?.name || '観光スポットB', type: 'sightseeing', icon: '🏯' });
    day2Events.push({ time: '17:00', title: 'ホテルへ帰還', type: 'hotel', icon: '🏨' });

    // Build Day 3 Timeline
    const depParts = depInput.split(':').map(Number);
    let depMin = depParts[0] * 60 + depParts[1];
    const stationArrMin = depMin - 30; // arrive 30 mins before departure
    const luggage = this.state.inputs.luggagePattern;
    const d3Spot = dest.spots[3] || dest.spots[1];
    
    let day3Events = [];
    day3Events.push({ time: '08:30', title: hotel.breakfastIncluded ? 'ホテルで朝食' : '周辺で朝食', type: 'food', icon: '🥐' });
    
    if (luggage === 'A') {
      day3Events.push({ time: '09:30', title: 'ホテルをチェックアウト（荷物を預ける）', type: 'hotel', icon: '🏨' });
      const startMin = 600; // 10:00
      const pickupMin = Math.max(585, stationArrMin - 40); // 少なくとも09:45
      const avail = pickupMin - startMin;

      if (avail > 100) {
        day3Events.push({ time: this.minToTime(startMin), title: d3Spot ? d3Spot.name : '宿周辺の観光地を散策', type: 'sightseeing', icon: '🚶' });
        day3Events.push({ time: this.minToTime(startMin + Math.floor(avail / 2)), title: 'お土産購入・市場散策', type: 'sightseeing', icon: '🛍️' });
      } else if (avail > 40) {
        day3Events.push({ time: this.minToTime(startMin), title: '宿周辺でお土産購入・散策', type: 'sightseeing', icon: '🛍️' });
      }
      day3Events.push({ time: this.minToTime(pickupMin), title: 'ホテルに戻り荷物をピックアップ', type: 'hotel', icon: '🧳' });

    } else if (luggage === 'B') {
      day3Events.push({ time: '09:30', title: 'ホテルをチェックアウト', type: 'hotel', icon: '🏨' });
      const lockerMin = Math.min(600, stationArrMin - 30); // 10:00 or earlier
      day3Events.push({ time: this.minToTime(lockerMin), title: `${dest.cityStation || dest.station}のコインロッカーに荷物を預ける`, type: 'transport', icon: '🛅' });
      
      const pickupMin = Math.max(lockerMin + 15, stationArrMin - 15);
      const avail = pickupMin - (lockerMin + 30);

      if (avail > 100) {
        day3Events.push({ time: this.minToTime(lockerMin + 30), title: d3Spot ? d3Spot.name : '駅周辺の観光地を散策', type: 'sightseeing', icon: '📸' });
        day3Events.push({ time: this.minToTime(lockerMin + 30 + Math.floor(avail / 2)), title: '駅周辺でお土産購入', type: 'sightseeing', icon: '🛍️' });
      } else if (avail > 40) {
        day3Events.push({ time: this.minToTime(lockerMin + 30), title: '駅周辺でお土産購入・散策', type: 'sightseeing', icon: '🛍️' });
      }
      day3Events.push({ time: this.minToTime(pickupMin), title: 'コインロッカーから荷物をピックアップ', type: 'transport', icon: '🧳' });

    } else {
      day3Events.push({ time: '09:30', title: 'ホテルをチェックアウト（荷物は持ち歩き）', type: 'hotel', icon: '🏨' });
      const startMin = 600; // 10:00
      const avail = stationArrMin - startMin - 30;

      if (avail > 100) {
        day3Events.push({ time: this.minToTime(startMin), title: '身軽に立ち寄れるスポット（カフェや展望台など）', type: 'sightseeing', icon: '☕' });
        day3Events.push({ time: this.minToTime(startMin + Math.floor(avail / 2)), title: '駅・空港周辺でお土産購入', type: 'sightseeing', icon: '🛍️' });
      } else if (avail > 40) {
        day3Events.push({ time: this.minToTime(startMin), title: '駅・空港周辺でお土産購入・散策', type: 'sightseeing', icon: '🛍️' });
      }
    }

    day3Events.push({ time: this.minToTime(stationArrMin), title: `${dest.cityStation || dest.station} 到着（出発の準備）`, type: 'transport', icon: '🚉' });
    day3Events.push({ time: this.minToTime(depMin), title: `${dest.cityStation || dest.station} 出発`, type: 'transport', icon: '🚄' });
    
    day3Events.push({
      type: 'transfer',
      title: img3Src ? '帰りの乗換経路（Yahoo!乗換案内スクショを参照）' : '帰りの移動（乗換スクショ未添付）',
      icon: '🚄', duration: null,
      reliability: returnRoute && returnRoute.reliabilityLevel
        ? reliability(returnRoute.reliabilityLevel, { note: '区間ごとの確からしさは右の交通ルートをご覧ください' })
        : null,
    });
    day3Events.push({ time: '', title: '自宅・出発地に帰着', type: 'transport', icon: '🏠' });

    // 運行期間のある路線（知床エアポートライナーなど）を旅行日で出し分けるため、
    // 出発日を渡す。日付が未入力なら null になり、今までどおり期間を見ずに出す
    const tripDate = inputs.departureDate || null;
    day1Events = this.fillMovementGaps(day1Events, hotel, dest, tripDate);
    day2Events = this.fillMovementGaps(day2Events, hotel, dest, tripDate);
    day3Events = this.fillMovementGaps(day3Events, hotel, dest, tripDate);

    this.enrichEventsWithLinks(day1Events, hotel, dest);
    this.enrichEventsWithLinks(day2Events, hotel, dest);
    this.enrichEventsWithLinks(day3Events, hotel, dest);

    const routeWarnings = this.checkRouteEfficiency(
      [day1Events, day2Events, day3Events], hotel, dest
    );

    // Render logic
    const ticketSection = `
        <div id="ticket-purchase-card" class="no-print" style="width:100%; background:white; padding: 20px; border-radius:12px; box-shadow: 0 2px 8px rgba(0,0,0,0.05); margin-bottom: 30px;">
          <h3 style="margin-top:0; border-bottom:2px solid #eee; padding-bottom:10px; color:var(--color-primary);">🎫 新幹線チケット（きっぷ）の購入</h3>
          <p style="font-size:0.95rem; color:#666; margin-bottom:15px;">※印刷には表示されません</p>
          <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            <a href="https://www.eki-net.com/personal/top/index" target="_blank" rel="noopener noreferrer" class="btn btn-primary" style="text-decoration: none; padding: 10px 20px; font-weight: bold;">えきねっと（JR東日本・北海道）で購入する</a>
            <a href="https://smart-ex.jp/" target="_blank" rel="noopener noreferrer" class="btn btn-primary" style="text-decoration: none; padding: 10px 20px; font-weight: bold; background-color: #f39c12; border-color: #e67e22;">スマートEX（東海道・山陽）で購入する</a>
          </div>
          ${this.buildTicketGuideButtons(outboundRoute, returnRoute)}
        </div>
    `;

    const reservationHtml = this.getDinnerReservationLinks(day1Events, day2Events, day3Events, dest);
    const reservationSection = reservationHtml ? `
        <div style="width:100%; background:white; padding: 20px; border-radius:12px; box-shadow: 0 2px 8px rgba(0,0,0,0.05); margin-bottom: 30px;">
          <h3 style="margin-top:0; border-bottom:2px solid #eee; padding-bottom:10px; color:#d35400;">📞 予約・確認が必要なレストラン</h3>
          ${reservationHtml}
        </div>
    ` : '';
    
    
    const costs = this.calculateTotalCost(hotel, day1Events, day2Events, day3Events);
    // 「実際の金額」は概算の計算には一切混ぜず、別の状態として
    // localStorageに保存する（キーは同じしおりを特定するもの）
    const actualCostKey = this.buildActualCostKey(hotel, dest);
    const actualCosts = this.loadActualCosts(actualCostKey);
    const actualTotal = this.computeActualTotal(actualCosts);
    const costHtml = `
      <div class="cost-summary-card" style="background:white; padding: 20px; border-radius:12px; box-shadow: 0 2px 8px rgba(0,0,0,0.05); margin-bottom: 30px;">
        <h3 style="margin-top:0; border-bottom:2px solid #eee; padding-bottom:10px; color:#27ae60;">💰 2名様 旅行代金（概算）</h3>
        <table class="estimate-cost-table" style="width: 100%; border-collapse: collapse; font-size: 1.05rem;">
          <tr style="border-bottom: 1px dashed #eee;">
            <td style="padding: 9px 0;">🚅 往復交通費 (東京方面目安)${this.renderReliabilityBadge(reliability(RELIABILITY.ESTIMATED, { note: '東京-函館間を想定した固定値です。出発地・目的地による差は反映していません' }))}</td>
            <td style="text-align: right; padding: 9px 0; white-space: nowrap;">¥${costs.shinkansen.toLocaleString()}</td>
          </tr>
          <tr style="border-bottom: 1px dashed #eee;">
            <td style="padding: 9px 0;">🏨 宿泊代 (${hotel.name} / 2泊)${this.renderReliabilityBadge(reliability(RELIABILITY.RESEARCHED, { note: '宿泊プランの公表料金に基づく目安です。時期により変動します' }))}</td>
            <td style="text-align: right; padding: 9px 0; white-space: nowrap;">¥${costs.accommodation.toLocaleString()}</td>
          </tr>
          <tr style="border-bottom: 1px dashed #eee;">
            <td style="padding: 9px 0;">🚌 現地移動費 (2泊3日・タクシー目安)${this.renderReliabilityBadge(reliability(RELIABILITY.ESTIMATED, { note: '所要分から距離を逆算し、公示運賃を当てはめた概算です' }))}</td>
            <td style="text-align: right; padding: 9px 0; white-space: nowrap;">¥${costs.taxi.toLocaleString()}</td>
          </tr>
          <tr style="border-bottom: 2px solid #333;">
            <td style="padding: 9px 0;">🍽️ 飲食代 (昼食・夕食目安)${this.renderReliabilityBadge(reliability(RELIABILITY.ESTIMATED, { note: '各店の予算帯から求めた概算です' }))}</td>
            <td style="text-align: right; padding: 9px 0; white-space: nowrap;">¥${costs.food.toLocaleString()}</td>
          </tr>
          <tr style="font-weight: bold; font-size: 1.25rem; color: #d35400;">
            <td style="padding: 12px 0;">概算合計</td>
            <td style="text-align: right; padding: 12px 0; white-space: nowrap;">¥${costs.total.toLocaleString()}</td>
          </tr>
        </table>
        ${this.renderActualCostMatrix(actualCosts)}
        <p style="font-size: 0.85em; color: #666; margin-top: 10px;">※新幹線・交通費は東京-函館間を想定した概算値（固定¥60,000）です。飛行機利用エリア（稚内・知床・根室等）では実際の航空券代を反映していないため、実際の運賃は別途ご確認ください。タクシー代と飲食代はスケジュールに基づく概算です。日程はタクシー利用で組んでおり、シャトルバス・市電の情報は参考表示のため合計に含めていません。「実際の金額」はご自身の記録です。未入力の項目は合計に含めません。</p>
        <div class="trip-memo-box no-print">
          <label class="trip-memo-label" for="trip-memo-input">📝 今回のふりかえりメモ（次回の旅へ残す）</label>
          <textarea id="trip-memo-input" class="trip-memo-input" rows="2" maxlength="300" placeholder="例：冬はタクシーが少し高かった／駅弁が美味しかった"></textarea>
        </div>
      </div>
    `;

    const container = document.getElementById('confirmed-content');
    
    container.innerHTML = `
      <div class="print-page-1" style="margin-bottom: 30px;">
        <div class="itinerary-header">
          <div class="itinerary-header-main">
            <h1 class="itinerary-header-title">${dest.name}滞在 特化型しおり</h1>
            <p class="itinerary-header-hotel">ご宿泊：<strong>${hotel.customUrl ? `<a href="${hotel.customUrl}" target="_blank" rel="noopener" style="color:var(--color-primary);">${hotel.name}</a>` : hotel.name}</strong></p>
          </div>
          <button type="button" id="btn-header-qr" class="header-qr-btn no-print" aria-label="スマホ用QRコードを表示" title="スマホ用QRコードを表示" aria-expanded="false" aria-controls="confirmed-qr-panel">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true">
              <rect x="3" y="3" width="6" height="6"></rect>
              <rect x="15" y="3" width="6" height="6"></rect>
              <rect x="3" y="15" width="6" height="6"></rect>
              <path d="M15 15h2v2h-2zM19 15h2v2h-2zM15 19h2v2h-2zM19 19h2v2h-2zM11 3v4M11 11h4M11 17v4"></path>
            </svg>
            <span class="header-qr-label">QR</span>
          </button>
        </div>
        <div id="confirmed-qr-panel" class="dev-link-panel confirmed-qr-panel no-print" hidden>
          <div class="dev-link-qr" aria-label="スマホ読み込み用QRコード"></div>
          <p class="dev-link-qr-hint">📷 スマホのカメラで読み取ってください</p>
          <p class="dev-link-error" role="status" hidden></p>
        </div>

        <div class="spots-gourmet-card" style="background:white; padding: 25px; border-radius:12px; box-shadow: 0 2px 8px rgba(0,0,0,0.05); margin-bottom: 30px;">
    <h3 style="margin-top:0; border-bottom:2px solid #eee; padding-bottom:10px; color: var(--color-primary);">🌟 ${dest.name} 厳選スポット＆グルメ</h3>
    <p style="font-size: 0.95rem; color: #666; margin-bottom: 20px; line-height: 1.5;">滞在型の旅行だからこそじっくり楽しめる、${dest.name}の魅力を凝縮した全リストです。行程の空き時間にぜひ訪れてみてください。</p>
    
    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 20px;">
      <div>
        <h4 style="margin: 0 0 10px 0; font-size: 1.05rem; color: #444; border-left: 4px solid #2980b9; padding-left: 10px;">📸 必見の観光スポット</h4>
        <ul style="margin: 0; padding-left: 20px; line-height: 1.8; font-size: 0.95rem;">
          ${dest.spots.map(s => {
            const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dest.name + ' ' + s.name)}`;
            return `<li><a href="${url}" target="_blank" rel="noopener noreferrer" style="color: #2980b9; text-decoration: none; font-weight: bold;">${s.name}</a> <span style="font-size:0.85em; color:#666;">(滞在目安: ${s.duration}分)</span></li>`;
          }).join('')}
        </ul>
      </div>
      <div>
        <h4 style="margin: 0 0 10px 0; font-size: 1.05rem; color: #444; border-left: 4px solid #e67e22; padding-left: 10px;">🍽️ おすすめ絶品グルメ</h4>
        <ul style="margin: 0; padding-left: 20px; line-height: 1.8; font-size: 0.95rem;">
          ${[
            ...(dest.restaurants?.dinner || []),
            ...(dest.restaurants?.lunch || []),
            ...(dest.restaurants?.snack || [])
          ].map(r => {
            const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dest.name + ' ' + r.name)}`;
            return `<li><a href="${url}" target="_blank" rel="noopener noreferrer" style="color: #e67e22; text-decoration: none; font-weight: bold;">${r.name}</a> <span style="font-size:0.85em; color:#666;">(${r.genre} / ${r.budget}円)</span></li>`;
          }).join('')}
        </ul>
      </div>
    </div>
  </div>

        ${ticketSection}
        ${reservationSection}
        <h3 class="section-title">${this.phrasesHtml(`🕒 ${dest.name} 2泊3日&nbsp;|滞在スケジュール`)}</h3>

        <!-- モバイル幅のときだけ、行きのヤフー画像がここに移動してくる（空のときは非表示） -->
        <div id="mobile-slot-outbound" class="mobile-route-slot"></div>

        <h4 style="color:var(--color-primary); border-bottom: 2px dashed #ccc; padding-bottom: 5px;">【1日目】 ${dest.name}へ到着</h4>
        <div class="day-section day-section-split" style="margin-bottom: 20px; padding: 15px; background:white; border-radius:12px; box-shadow: 0 2px 8px rgba(0,0,0,0.05);">
          <div class="day-section-timeline-col">
            ${this.renderTimeline(day1Events)}
          </div>
          <div class="route-column" id="route-column-outbound">
            ${this.renderRouteFallback(outboundRoute, '🚄 行きの交通ルート', !!img1Src)}
            ${img1Src ? `<div id="route-image-outbound" style="background:#f9f9f9; padding: 10px; border-radius: 8px; border: 1px solid #eee; break-inside: avoid; page-break-inside: avoid;"><h5 style="margin:0 0 10px 0; text-align:center; color:#555;"><span class="ph">🚄 行きの乗換経路</span><span class="ph">（実際の検索結果）</span></h5><img src="${img1Src}" style="width: 100%; display: block; border-radius: 4px; border: 1px solid #ddd;"></div>` : ''}
          </div>
        </div>

        <h4 style="color:var(--color-primary); border-bottom: 2px dashed #ccc; padding-bottom: 5px;">【2日目】 終日フリー・観光</h4>
        <div class="day-section" style="margin-bottom: 20px; padding: 15px; background:white; border-radius:12px; box-shadow: 0 2px 8px rgba(0,0,0,0.05);">
          ${this.renderTimeline(day2Events)}
        </div>

        <h4 style="color:var(--color-primary); border-bottom: 2px dashed #ccc; padding-bottom: 5px;">【3日目】 ${dest.name}を出発</h4>
        <div class="day-section day-section-split" style="margin-bottom: 20px; padding: 15px; background:white; border-radius:12px; box-shadow: 0 2px 8px rgba(0,0,0,0.05);">
          <div class="day-section-timeline-col">
            ${this.renderTimeline(day3Events)}
          </div>
          <div class="route-column" id="route-column-return">
            ${this.renderRouteFallback(returnRoute, '🚄 帰りの交通ルート', !!img3Src)}
            ${img3Src ? `<div id="route-image-return" style="background:#f9f9f9; padding: 10px; border-radius: 8px; border: 1px solid #eee; break-inside: avoid; page-break-inside: avoid;"><h5 style="margin:0 0 10px 0; text-align:center; color:#555;"><span class="ph">🚄 帰りの乗換経路</span><span class="ph">（実際の検索結果）</span></h5><img src="${img3Src}" style="width: 100%; display: block; border-radius: 4px; border: 1px solid #ddd;"></div>` : ''}
          </div>
        </div>

        <!-- モバイル幅のときだけ、帰りのヤフー画像と「切符の出し方」ボタンがここに移動してくる -->
        <div id="mobile-slot-return" class="mobile-route-slot"></div>
        <div id="mobile-slot-ticket-guide" class="mobile-route-slot no-print"></div>

      <div class="checklist-card" style="background:white; padding: 20px; border-radius:12px; box-shadow: 0 2px 8px rgba(0,0,0,0.05); margin-bottom: 30px; break-inside: avoid; page-break-inside: avoid;">
          <h3 style="margin-top:0; border-bottom:2px solid #eee; padding-bottom:10px;">🎒 持ち物チェックリスト</h3>
          <ul id="checklist-items-container" class="checklist-items-grid"></ul>
          <div class="checklist-add-form no-print">
            <input type="text" id="checklist-add-input" class="checklist-add-input" placeholder="例：折りたたみ傘・カイロ" maxlength="40">
            <button type="button" id="btn-checklist-add" class="checklist-add-btn">＋ 追加</button>
          </div>
          <p class="checklist-add-hint no-print">追加した持ち物は次回の旅行でも自動で表示されます（Googleドライブ連携でスマホ・PC共有）</p>
        </div>
      </div>
      ${costHtml}
      ${routeWarnings.length > 0 ? `
        <div class="no-print" style="background:#fff3cd; border:2px solid #ffc107; padding:20px; border-radius:12px; margin-bottom:30px;">
          <h3 style="margin-top:0; color:#856404;">⚠️ 経路効率チェック</h3>
          <p style="font-size:0.9rem; color:#856404; margin-bottom:10px;">以下の区間で非効率な移動（行ったり来たり）が検出されました：</p>
          <ul style="margin:0; padding-left:20px; color:#856404; font-size:0.95rem; line-height:1.8;">
            ${routeWarnings.map(w => `<li>${w}</li>`).join('')}
          </ul>
          <p style="font-size:0.85rem; color:#997a00; margin-top:10px; margin-bottom:0;">見学地の順序を並べ替えると、移動時間とタクシー代を節約できるかもしれません。</p>
        </div>
      ` : ''}
    `;

    this.state.finalShioriData = {
      dest,
      hotel,
      day1Events,
      day2Events,
      day3Events,
      img1Src,
      img3Src,
      departureDate: inputs.departureDate || '',
    };
    this.renderMobileDayShiori(this.state.finalShioriData);
    const restoreMobileDay = !!this.state.openedInMobileDayMode || !!this.state.returnToMobileDay;
    this.state.returnToMobileDay = false;
    this.setMobileDayView(restoreMobileDay);

    this.updatePrintScreenshotsLayout();
    this.bindHeaderQrButton();
    this.bindTicketGuideButtons();
    this.renderTicketGuidePrint();
    // innerHTML の再代入で入力イベントは失われるため、都度束ね直す
    this.bindChecklistEvents(actualCostKey);
    const currentTripHash = this.extractTripHash(actualCostKey);
    const currentDestKey = this.resolveDestination(inputs.destination) || '';
    if (img1Src) await this.saveLocalScreenshotCache('out', img1Src, currentTripHash, currentDestKey);
    if (img3Src) await this.saveLocalScreenshotCache('ret', img3Src, currentTripHash, currentDestKey);
    if (window.KoharuDriveSync && KoharuDriveSync.isSignedIn() && currentTripHash
      && (typeof KoharuDriveSync.hasActiveToken !== 'function' || KoharuDriveSync.hasActiveToken())) {
      this._screenshotUploadPromise = (async () => {
        if (img1Src) await KoharuDriveSync.saveScreenshot('out', img1Src, currentTripHash, currentDestKey);
        if (img3Src) await KoharuDriveSync.saveScreenshot('ret', img3Src, currentTripHash, currentDestKey);
      })().catch(() => {});
    }
    const tripCostMeta = {
      key: actualCostKey,
      destName: dest.name,
      hotelName: hotel.name,
      departureDate: inputs.departureDate || '',
      luggagePattern: inputs.luggagePattern || 'A',
      estimates: {
        shinkansen: costs.shinkansen,
        accommodation: costs.accommodation,
        taxi: costs.taxi,
        food: costs.food,
      },
    };
    this.state.currentTripCostMeta = tripCostMeta;
    this.bindActualCostInputs(actualCostKey, tripCostMeta);
    // 組み立て直後は常に2カラム構造なので、モバイル幅なら並べ替える
    this.applyMobileItineraryOrder();
    this.showStep('confirmed');
    window.scrollTo(0,0);
  },

  // ============================================================
  // スマホ当日用しおり（1〜3日目タブ＋お店・スポット＋1ファイルHTML保存）
  // ============================================================
  buildDayPlacesHtml(dest) {
    const spotsHtml = (dest.spots || []).map((s) => {
      const mapUrl = this.getGoogleMapsUrl(`${dest.name} ${s.name}`);
      const infoUrl = s.officialUrl || this.getGoogleSearchUrl(`${dest.name} ${s.name}`);
      const meta = s.duration ? `滞在目安 約${s.duration}分` : '';
      return `
        <li class="mds-spot-item">
          <div class="mds-spot-name">${this.escapeHtml(s.name)}</div>
          ${meta ? `<div class="mds-spot-meta">${this.escapeHtml(meta)}</div>` : ''}
          <div class="event-links">
            <a href="${this.escapeHtml(mapUrl)}" target="_blank" rel="noopener" class="event-link-btn event-link-map">📍 Googleマップ</a>
            <a href="${this.escapeHtml(infoUrl)}" target="_blank" rel="noopener" class="event-link-btn event-link-info">🔍 スポット情報</a>
          </div>
        </li>`;
    }).join('');

    const restaurants = [
      ...(dest.restaurants?.lunch || []).map((r) => ({ ...r, mealLabel: '昼食' })),
      ...(dest.restaurants?.dinner || []).map((r) => ({ ...r, mealLabel: '夕食' })),
      ...(dest.restaurants?.snack || []).map((r) => ({ ...r, mealLabel: '食べ歩き・カフェ' })),
    ];
    const foodHtml = restaurants.map((r) => {
      const mapUrl = this.getGoogleMapsUrl(`${dest.name} ${r.name}`);
      const foodUrl = r.tabelogUrl || this.getTabelogUrl(r.name, r.area || dest.name);
      const parts = [r.mealLabel, r.genre, r.budget ? `約${r.budget}円` : ''].filter(Boolean);
      return `
        <li class="mds-spot-item">
          <div class="mds-spot-name">${this.escapeHtml(r.name)}</div>
          <div class="mds-spot-meta">${this.escapeHtml(parts.join('・'))}</div>
          <div class="event-links">
            <a href="${this.escapeHtml(mapUrl)}" target="_blank" rel="noopener" class="event-link-btn event-link-map">📍 Googleマップ</a>
            <a href="${this.escapeHtml(foodUrl)}" target="_blank" rel="noopener" class="event-link-btn event-link-food">🍽️ お店紹介</a>
          </div>
        </li>`;
    }).join('');

    return `
      <div class="mds-day-card">
        <h3 class="mds-day-title">📸 ${this.escapeHtml(dest.name)}の観光スポット</h3>
        <ul class="mds-spot-list">${spotsHtml}</ul>
      </div>
      <div class="mds-day-card">
        <h3 class="mds-day-title">🍽️ ${this.escapeHtml(dest.name)}のおすすめグルメ</h3>
        <ul class="mds-spot-list">${foodHtml}</ul>
      </div>`;
  },

  buildShioriTimelineHtml(events, includeLinkClass = '') {
    let html = '<div class="timeline">';
    events.forEach((e) => {
      const titleHtml = e.mapsUrl
        ? `<a href="${this.escapeHtml(e.mapsUrl)}" target="_blank" rel="noopener" class="map-link">${this.formatTitleWithMapIcon(e.title, true)}</a>`
        : this.escapeHtml(e.title);

      if (e.type === 'transfer') {
        html += `
          <div class="timeline-item type-transfer">
            <div class="timeline-time"></div>
            <div class="timeline-dot"></div>
            <div class="timeline-content">
              ${e.duration ? `<span class="transfer-duration">${this.escapeHtml(e.duration)}</span>` : ''}
              <span class="transfer-icon">${e.icon || ''}</span>
              <span class="transfer-label">${this.escapeHtml(e.title)}</span>
              ${e.cost ? ` <span class="transfer-cost" style="margin-left: 8px; color: #e67e22; font-weight: bold; font-size: 0.85em;">${this.escapeHtml(e.cost)}</span>` : ''}
              ${this.renderReliabilityBadge(e.reliability)}
              ${this.renderReliabilityCaveat(e.reliability)}
              ${e.detail ? `<div class="timeline-detail" style="margin-top: 5px;">${e.detail}</div>` : ''}
            </div>
          </div>`;
      } else {
        const linksHtml = e.links && e.links.length > 0
          ? `<div class="event-links ${includeLinkClass}">${e.links.map((lk) => `<a href="${this.escapeHtml(lk.url)}" target="_blank" rel="noopener" class="event-link-btn event-link-${this.escapeHtml(lk.kind)}">${lk.icon} ${this.escapeHtml(lk.label)}</a>`).join('')}</div>`
          : '';
        html += `
          <div class="timeline-item type-${this.escapeHtml(e.type)}">
            <div class="timeline-time">${this.escapeHtml(e.time || '')}</div>
            <div class="timeline-dot"></div>
            <div class="timeline-content">
              <div class="timeline-title">${titleHtml}</div>
              ${e.detail ? `<div class="timeline-detail" style="margin-top: 5px;">${e.detail}</div>` : ''}
              ${linksHtml}
            </div>
          </div>`;
      }
    });
    html += '</div>';
    return html;
  },

  renderMobileDayShiori(data) {
    const el = document.getElementById('mobile-day-shiori');
    if (!el || !data) return;
    const { dest, hotel, day1Events, day2Events, day3Events, img1Src, img3Src, departureDate } = data;
    const d1Label = this.formatDayDateLabel(departureDate, 0);
    const d2Label = this.formatDayDateLabel(departureDate, 1);
    const d3Label = this.formatDayDateLabel(departureDate, 2);

    const signedIn = Boolean(window.KoharuDriveSync && KoharuDriveSync.isSignedIn());
    const driveStatus = (window.KoharuDriveSync && typeof KoharuDriveSync.getStatus === 'function')
      ? KoharuDriveSync.getStatus()
      : {};
    const hasActiveToken = Boolean(
      window.KoharuDriveSync
      && typeof KoharuDriveSync.hasActiveToken === 'function'
      && KoharuDriveSync.hasActiveToken()
    );
    const needReauth = signedIn && (driveStatus.state === 'reauth' || !hasActiveToken);
    const buildMdsRouteBlock = (src, label, alt) => {
      if (src) {
        return `<div class="mds-route-card"><div class="mds-route-card-title">🚄 ${this.escapeHtml(label)}（Yahoo!乗換案内）</div><img src="${src}" alt="${this.escapeHtml(alt)}"></div>`;
      }
      if (!window.KoharuDriveSync || !KoharuDriveSync.isConfigured()) {
        return '';
      }
      if (!signedIn) {
        return `<div class="mds-drive-prompt"><p>☁️ Googleドライブと連携すると、<br>${this.escapeHtml(label)}のスクショを表示できます。</p><button type="button" class="btn-drive btn-drive-primary btn-mds-drive-connect">Googleドライブと連携する</button></div>`;
      }
      if (needReauth) {
        return `<div class="mds-drive-prompt"><p>☁️ Googleドライブと再連携すると、<br>${this.escapeHtml(label)}のスクショを表示できます。</p><button type="button" class="btn-drive btn-drive-primary btn-mds-drive-connect">Googleドライブと再連携する</button></div>`;
      }
      return `<div class="mds-drive-prompt"><p>📷 ${this.escapeHtml(label)}のスクショが<br>まだ登録されていません。</p><button type="button" class="btn-drive btn-mds-drive-reload">🔄 Googleドライブから再読込</button></div>`;
    };

    el.innerHTML = `
      <div class="mds-header">
        <div class="mds-header-main">
          <h2>${this.escapeHtml(dest.name)} 当日しおり</h2>
          <p>${hotel.customUrl ? `<a href="${this.escapeHtml(hotel.customUrl)}" target="_blank" rel="noopener noreferrer">${this.escapeHtml(hotel.name)}</a>` : this.escapeHtml(hotel.name)}（${this.escapeHtml(hotel.area || '')}）</p>
        </div>
        <button type="button" id="btn-mds-qr" class="header-qr-btn no-print" aria-label="同行者にQRコードで共有" title="同行者にQRコードで共有" aria-expanded="false" aria-controls="mds-qr-panel">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true">
            <rect x="3" y="3" width="6" height="6"></rect>
            <rect x="15" y="3" width="6" height="6"></rect>
            <rect x="3" y="15" width="6" height="6"></rect>
            <path d="M15 15h2v2h-2zM19 15h2v2h-2zM15 19h2v2h-2zM19 19h2v2h-2zM11 3v4M11 11h4M11 17v4"></path>
          </svg>
          <span class="header-qr-label">QR</span>
        </button>
      </div>
      <div id="mds-qr-panel" class="dev-link-panel confirmed-qr-panel mds-qr-panel no-print" hidden>
        <div class="dev-link-qr" aria-label="同行者共有用QRコード"></div>
        <p class="dev-link-qr-hint">📷 同行者のスマホで読み取ってください</p>
        <p class="dev-link-error" role="status" hidden></p>
      </div>
      <div class="mds-tabs" role="tablist" aria-label="当日しおりの切り替え">
        <button type="button" class="mds-tab-btn is-active" role="tab" aria-selected="true" data-mds-tab="day1"><span>1日目</span><span class="mds-tab-date">${this.escapeHtml(d1Label)}</span></button>
        <button type="button" class="mds-tab-btn" role="tab" aria-selected="false" data-mds-tab="day2"><span>2日目</span><span class="mds-tab-date">${this.escapeHtml(d2Label)}</span></button>
        <button type="button" class="mds-tab-btn" role="tab" aria-selected="false" data-mds-tab="day3"><span>3日目</span><span class="mds-tab-date">${this.escapeHtml(d3Label)}</span></button>
        <button type="button" class="mds-tab-btn" role="tab" aria-selected="false" data-mds-tab="places"><span>お店・他</span><span class="mds-tab-date">一覧</span></button>
      </div>
      <div id="mds-panel-day1" class="mds-panel is-active" role="tabpanel">
        ${buildMdsRouteBlock(img1Src, '行きの乗換経路', '行きの乗換ルート')}
        <div class="mds-day-card">
          <h3 class="mds-day-title">1日目：${this.escapeHtml(dest.name)}へ到着</h3>
          ${this.buildShioriTimelineHtml(day1Events)}
        </div>
      </div>
      <div id="mds-panel-day2" class="mds-panel" role="tabpanel">
        <div class="mds-day-card">
          <h3 class="mds-day-title">2日目：終日フリー・観光</h3>
          ${this.buildShioriTimelineHtml(day2Events)}
        </div>
      </div>
      <div id="mds-panel-day3" class="mds-panel" role="tabpanel">
        <div class="mds-day-card">
          <h3 class="mds-day-title">3日目：${this.escapeHtml(dest.name)}を出発</h3>
          ${this.buildShioriTimelineHtml(day3Events)}
        </div>
        ${buildMdsRouteBlock(img3Src, '帰りの乗換経路', '帰りの乗換ルート')}
      </div>
      <div id="mds-panel-places" class="mds-panel" role="tabpanel">
        ${this.buildDayPlacesHtml(dest)}
      </div>
    `;

    el.querySelectorAll('.mds-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.switchMobileDayTab(btn.dataset.mdsTab));
    });
    el.querySelectorAll('.btn-mds-drive-connect').forEach((btn) => {
      btn.addEventListener('click', () => this.connectGoogleDrive());
    });
    el.querySelectorAll('.btn-mds-drive-reload').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await this.refreshConfirmedScreenshotsFromDrive();
      });
    });
    this.bindQrToggle('btn-mds-qr', 'mds-qr-panel');
  },

  switchMobileDayTab(tabKey) {
    const el = document.getElementById('mobile-day-shiori');
    if (!el) return;
    el.querySelectorAll('.mds-tab-btn').forEach((btn) => {
      const active = btn.dataset.mdsTab === tabKey;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    el.querySelectorAll('.mds-panel').forEach((panel) => {
      panel.classList.toggle('is-active', panel.id === `mds-panel-${tabKey}`);
    });
  },

  bindQrToggle(btnId, panelId) {
    const btn = document.getElementById(btnId);
    const panel = document.getElementById(panelId);
    if (!btn || !panel) return;
    const qrBox = panel.querySelector('.dev-link-qr');
    const errBox = panel.querySelector('.dev-link-error');

    const closePanel = () => {
      panel.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    };

    btn.addEventListener('click', () => {
      if (!panel.hidden) {
        closePanel();
        return;
      }
      let url;
      try {
        url = this.buildShareUrl();
      } catch (e) {
        panel.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        if (qrBox) qrBox.innerHTML = '';
        if (errBox) {
          errBox.textContent = `QRコードを作れませんでした：${e.message}`;
          errBox.hidden = false;
        }
        return;
      }
      panel.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      if (errBox) {
        errBox.textContent = '';
        errBox.hidden = true;
      }
      if (qrBox) {
        qrBox.innerHTML = '';
        if (typeof QRCode !== 'undefined') {
          try {
            new QRCode(qrBox, {
              text: url,
              width: 220,
              height: 220,
              correctLevel: QRCode.CorrectLevel.L,
            });
          } catch (err) {
            if (errBox) {
              errBox.textContent = 'QRコードの作成に失敗しました。';
              errBox.hidden = false;
            }
          }
        } else if (errBox) {
          errBox.textContent = 'QRライブラリが読み込めませんでした。';
          errBox.hidden = false;
        }
      }
    });

    if (!this._headerQrBeforePrintBound) {
      this._headerQrBeforePrintBound = true;
      window.addEventListener('beforeprint', () => {
        [['btn-header-qr', 'confirmed-qr-panel'], ['btn-mds-qr', 'mds-qr-panel']].forEach(([bId, pId]) => {
          const p = document.getElementById(pId);
          const b = document.getElementById(bId);
          if (p) p.hidden = true;
          if (b) b.setAttribute('aria-expanded', 'false');
        });
      });
    }
  },

  bindHeaderQrButton() {
    this.bindQrToggle('btn-header-qr', 'confirmed-qr-panel');
  },

  setMobileDayView(isOn) {
    const mds = document.getElementById('mobile-day-shiori');
    const full = document.getElementById('confirmed-content');
    const confirmedStep = document.getElementById('step-confirmed');
    const moreTools = document.getElementById('confirmed-more-tools');
    const btn = document.getElementById('btn-day-view-toggle');
    if (!mds || !full) return;
    const on = !!isOn;
    this.state.isMobileDayView = on;
    mds.hidden = !on;
    full.hidden = on;
    if (confirmedStep) confirmedStep.classList.toggle('is-mobile-day-view', on);
    if (moreTools) moreTools.open = !on;
    if (btn) {
      btn.textContent = on
        ? '📄 しおり全体に戻す'
        : '📱 当日用しおり（1〜3日目）';
    }
    if (!on && this.state.openedInMobileDayMode && this.state.currentStep === 'confirmed') {
      this.pushMobileSubHistory();
    }
    this.updateMobileReturnUI();
  },

  toggleMobileDayView() {
    const mds = document.getElementById('mobile-day-shiori');
    if (!mds) return;
    const willOpen = mds.hidden;
    this.setMobileDayView(willOpen);
    if (willOpen) this.switchMobileDayTab('day1');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  buildStandaloneMobileShioriHtml(data) {
    if (!data) return '';
    const { dest, hotel, day1Events, day2Events, day3Events, img1Src, img3Src, departureDate } = data;
    const d1Label = this.formatDayDateLabel(departureDate, 0);
    const d2Label = this.formatDayDateLabel(departureDate, 1);
    const d3Label = this.formatDayDateLabel(departureDate, 2);
    const title = `${dest.name} 当日しおり — こはる`;

    return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>${this.escapeHtml(title)}</title>
  <style>
    *, *::before, *::after {
      box-sizing: border-box;
      -webkit-user-select: none;
      user-select: none;
      -webkit-touch-callout: none;
    }
    input, textarea, [contenteditable="true"], [contenteditable=""],
    .allow-select, .allow-select * {
      -webkit-user-select: text;
      user-select: text;
      -webkit-touch-callout: default;
    }
    body {
      margin: 0;
      padding: 14px 12px calc(28px + env(safe-area-inset-bottom, 0px));
      font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic", sans-serif;
      background: #f5f8fc;
      color: #1f2933;
      line-height: 1.55;
    }
    .wrap { max-width: 680px; margin: 0 auto; }
    .mds-header {
      text-align: center; padding: 14px 12px; margin-bottom: 12px;
      background: #e6f0fb; border-radius: 12px;
    }
    .mds-header h1 { margin: 0 0 4px 0; font-size: 1.3rem; color: #1b5fa8; }
    .mds-header p { margin: 0; font-size: 0.85rem; color: #4a5968; }
    .mds-header a { color: #124e8c; font-weight: 700; text-decoration: none; }
    .mds-tabs {
      position: sticky; top: 0; z-index: 30;
      display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px;
      padding: 6px; margin-bottom: 14px;
      background: #f5f8fc; border: 1px solid #d5e0ec;
      border-radius: 12px; box-shadow: 0 2px 8px rgba(0,0,0,0.06);
    }
    .mds-tab-btn {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      min-width: 0; min-height: 46px; padding: 4px 2px;
      border: none; border-radius: 8px; background: transparent;
      color: #3e4c59; font-size: 0.8rem; font-weight: 700;
      line-height: 1.2; white-space: nowrap; cursor: pointer;
    }
    .mds-tab-date { font-size: 0.65rem; font-weight: 400; color: #667584; margin-top: 2px; }
    .mds-tab-btn.is-active { background: #1c6fc9; color: #fff; }
    .mds-tab-btn.is-active .mds-tab-date { color: rgba(255,255,255,0.92); }
    .mds-panel { display: none; }
    .mds-panel.is-active { display: block; }
    .mds-day-card {
      background: #fff; border: 1px solid #dce6ee; border-radius: 12px;
      padding: 14px 12px; margin-bottom: 14px; box-shadow: 0 1px 3px rgba(0,0,0,0.05);
    }
    .mds-day-title {
      margin: 0 0 10px 0; padding-bottom: 6px; font-size: 1.02rem;
      color: #1b5fa8; border-bottom: 1px solid #e4ecf3;
    }
    .mds-route-card {
      background: #fff; border: 1px solid #d7e2ee; border-radius: 12px;
      padding: 10px; margin-bottom: 12px; box-shadow: 0 2px 6px rgba(0,0,0,0.04);
    }
    #mds-panel-day3 .mds-route-card { margin-top: 12px; margin-bottom: 0; }
    .mds-route-card-title { font-size: 0.9rem; font-weight: 700; color: #1f5f99; text-align: center; margin-bottom: 8px; }
    .mds-route-card img { display: block; width: 100%; height: auto; border-radius: 8px; border: 1px solid #e2e8f0; }
    .timeline { position: relative; padding-left: 58px; }
    .timeline::before {
      content: ''; position: absolute; left: 51px; top: 0; bottom: 0;
      width: 2px; background: #dce6ee;
    }
    .timeline-item { position: relative; padding: 6px 0 14px 16px; }
    .timeline-item:last-child { padding-bottom: 0; }
    .timeline-time {
      position: absolute; left: -58px; top: 7px; width: 45px;
      text-align: right; font-size: 0.86rem; font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .timeline-dot {
      position: absolute; left: -11px; top: 10px; width: 10px; height: 10px;
      border-radius: 50%; background: #b9c7d6; border: 2px solid #fff;
    }
    .type-food .timeline-dot { background: #e8720c; }
    .type-transport .timeline-dot { background: #2e86de; }
    .type-hotel .timeline-dot { background: #f2994a; }
    .type-sightseeing .timeline-dot, .type-spot .timeline-dot { background: #2e9e6b; }
    .type-transfer { padding: 3px 0 3px 16px; }
    .type-transfer .timeline-dot { width: 8px; height: 8px; left: -10px; top: 8px; background: #fff; border: 1.5px dashed #6c7a89; }
    .type-transfer .timeline-content { font-size: 0.8rem; color: #5b6b78; line-height: 1.5; }
    .transfer-duration { display: inline-block; margin-right: 5px; padding: 1px 6px; border-radius: 6px; background: #eef4fa; color: #1b5fa8; font-weight: 700; font-size: 0.72rem; }
    .timeline-title { font-size: 0.96rem; font-weight: 700; }
    .map-link { color: inherit; text-decoration: none; overflow-wrap: anywhere; word-break: break-word; }
    .map-icon { font-size: 0.78rem; margin-left: 3px; opacity: 0.7; }
    .nowrap-tail { white-space: nowrap; display: inline; }
    .timeline-detail { font-size: 0.82rem; color: #4a5968; line-height: 1.5; }
    .rl-badge { display: inline-block; margin-left: 5px; padding: 0 6px; border-radius: 999px; font-size: 0.68rem; font-weight: 700; border: 1px solid #cbd5e1; background: #f8fafc; color: #334155; vertical-align: middle; }
    .rl-caveat { font-size: 0.78rem; color: #8a5a00; background: #fff8e6; padding: 4px 8px; border-radius: 6px; margin-top: 4px; line-break: strict; }
    .event-links { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
    .event-link-btn {
      display: inline-flex; align-items: center; gap: 3px;
      min-height: 36px; padding: 4px 10px; border-radius: 999px;
      font-size: 0.78rem; font-weight: 600; text-decoration: none; white-space: nowrap;
      border: 1px solid #d5dfe9; background: #fff; color: #3e4c59;
    }
    .event-link-map { border-color: #2e86de; color: #155196; background: #eaf4fe; }
    .event-link-food { border-color: #e67e22; color: #a45107; background: #fef2e6; }
    .event-link-info { border-color: #2e9e6b; color: #1b6b46; background: #e9f7f0; }
    .event-link-hotel { border-color: #c77a28; color: #8a5012; background: #fdf2e6; }
    .mds-spot-list { list-style: none; margin: 0; padding: 0; }
    .mds-spot-item { padding: 10px 0; border-bottom: 1px dashed #e1e8f0; }
    .mds-spot-item:last-child { border-bottom: none; padding-bottom: 0; }
    .mds-spot-name { font-size: 0.95rem; font-weight: 700; color: #1f2933; }
    .mds-spot-meta { font-size: 0.8rem; color: #5b6b78; margin-top: 2px; }
    .ph { display: inline-block; }
    @media print {
      .mds-tabs, .event-links { display: none !important; }
      .mds-panel { display: block !important; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="mds-header">
      <h1>${this.escapeHtml(dest.name)} 当日しおり</h1>
      <p>${hotel.customUrl ? `<a href="${this.escapeHtml(hotel.customUrl)}" target="_blank" rel="noopener">${this.escapeHtml(hotel.name)}</a>` : this.escapeHtml(hotel.name)}（${this.escapeHtml(hotel.area || '')}）</p>
    </div>
    <div class="mds-tabs" role="tablist" aria-label="当日しおりの切り替え">
      <button type="button" class="mds-tab-btn is-active" role="tab" aria-selected="true" data-mds-tab="day1"><span>1日目</span><span class="mds-tab-date">${this.escapeHtml(d1Label)}</span></button>
      <button type="button" class="mds-tab-btn" role="tab" aria-selected="false" data-mds-tab="day2"><span>2日目</span><span class="mds-tab-date">${this.escapeHtml(d2Label)}</span></button>
      <button type="button" class="mds-tab-btn" role="tab" aria-selected="false" data-mds-tab="day3"><span>3日目</span><span class="mds-tab-date">${this.escapeHtml(d3Label)}</span></button>
      <button type="button" class="mds-tab-btn" role="tab" aria-selected="false" data-mds-tab="places"><span>お店・他</span><span class="mds-tab-date">一覧</span></button>
    </div>
    <section id="mds-panel-day1" class="mds-panel is-active" role="tabpanel">
      ${img1Src ? `<div class="mds-route-card"><div class="mds-route-card-title">🚄 行きの乗換経路（Yahoo!乗換案内）</div><img src="${img1Src}" alt="行きの乗換ルート"></div>` : ''}
      <div class="mds-day-card">
        <h3 class="mds-day-title">1日目：${this.escapeHtml(dest.name)}へ到着</h3>
        ${this.buildShioriTimelineHtml(day1Events)}
      </div>
    </section>
    <section id="mds-panel-day2" class="mds-panel" role="tabpanel">
      <div class="mds-day-card">
        <h3 class="mds-day-title">2日目：終日フリー・観光</h3>
        ${this.buildShioriTimelineHtml(day2Events)}
      </div>
    </section>
    <section id="mds-panel-day3" class="mds-panel" role="tabpanel">
      <div class="mds-day-card">
        <h3 class="mds-day-title">3日目：${this.escapeHtml(dest.name)}を出発</h3>
        ${this.buildShioriTimelineHtml(day3Events)}
      </div>
      ${img3Src ? `<div class="mds-route-card"><div class="mds-route-card-title">🚄 帰りの乗換経路（Yahoo!乗換案内）</div><img src="${img3Src}" alt="帰りの乗換ルート"></div>` : ''}
    </section>
    <section id="mds-panel-places" class="mds-panel" role="tabpanel">
      ${this.buildDayPlacesHtml(dest)}
    </section>
  </div>
  <script>
    (function () {
      var OK = 'input, textarea, [contenteditable="true"], [contenteditable=""], .allow-select';
      function el(n) { return n && (n.nodeType === 1 ? n : n.parentElement); }
      function canSelect(n) { var e = el(n); return !!(e && e.closest && e.closest(OK)); }
      document.addEventListener('selectstart', function (e) { if (!canSelect(e.target)) e.preventDefault(); });
      document.addEventListener('selectionchange', function () {
        var s = window.getSelection && window.getSelection();
        if (!s || s.isCollapsed) return;
        if (canSelect(document.activeElement) || canSelect(s.anchorNode)) return;
        s.removeAllRanges();
      });
      var btns = document.querySelectorAll('.mds-tab-btn');
      var panels = document.querySelectorAll('.mds-panel');
      btns.forEach(function (btn) {
        btn.addEventListener('click', function () {
          var target = btn.getAttribute('data-mds-tab');
          btns.forEach(function (b) {
            var active = b === btn;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-selected', active ? 'true' : 'false');
          });
          panels.forEach(function (p) {
            p.classList.toggle('is-active', p.id === 'mds-panel-' + target);
          });
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
      });
    })();
  <\/script>
</body>
</html>`;
  },

  exportMobileShioriHtml() {
    const data = this.state.finalShioriData;
    if (!data) return;
    const html = this.buildStandaloneMobileShioriHtml(data);
    const datePart = data.departureDate ? `_${data.departureDate}` : '';
    const filename = `koharu_${data.dest.name}${datePart}.html`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  // ============================================================
  // シニア旅行者向け：改札での切符の出し方ガイド
  // ============================================================
  // 案内の文章（改札の仕組みの一般論）は固定で、駅名・列車名だけを
  // buildTicketGuide()（js/data.js）が返す構造データから差し替える。
  // 新幹線区間を含まない行程（飛行機ルート等）は guide が null になり、
  // ボタン自体を出さない

  // 「はやぶさ特急券」のような券名を作る。列車名が総称（'新幹線'）のときは
  // 実在しない券名になってしまうため、単に「特急券」と呼ぶ
  ticketName(train) {
    if (!train) return '特急券';
    return train.generic ? '特急券' : `${train.name}特急券`;
  },

  // 文中で列車そのものを指すときの呼び方
  ticketTrainLabel(train) {
    if (!train) return '新幹線';
    return train.generic ? '新幹線' : train.name;
  },

  // 段落の最後のひとまとまり（最後の句読点より後ろ）を inline-block でくくり、
  // その中で改行が起きないようにする。これをしないと最終行が「です。」のように
  // 数文字だけ残る「孤立行」になる（CLAUDE.md の日本語テキストのレイアウト規則）。
  // 余白や字間の調整だけでは 360px 幅で消しきれなかったため、この手当てを併用する
  tgNoOrphanTail(text) {
    if (typeof text !== 'string' || text.length < 10) return text;
    // エスケープ済みの文字参照やタグを途中で割らないよう、含む場合は何もしない
    if (/[<>&]/.test(text)) return text;
    // Intl.Segmenter が無いブラウザでは元の文字列のまま返す（崩れはしない）
    if (typeof Intl === 'undefined' || !Intl.Segmenter) return text;

    const segmenter = new Intl.Segmenter('ja', { granularity: 'word' });
    const raw = [];
    for (const { segment } of segmenter.segment(text)) raw.push(segment);
    if (raw.length < 2) return text;

    // 語の単位をそのまま使うと「乗車券」が「乗車」＋「券」、「持っている」が
    // 「持」＋「っている」のように分かれ、熟語や活用の途中で改行されてしまう。
    // 前の語にくっつけてよいものをまとめ、文節に近いかたまりに直す。
    // 長くしすぎると狭い画面で行が大きく余るので9文字までにする
    const MAX = 9;
    const units = [];
    for (const seg of raw) {
      const prev = units.length ? units[units.length - 1] : null;
      // 句読点・閉じ括弧・小書きかな・長音・繰り返し記号は行頭に来てはいけないので、
      // 長さの上限にかかわらず必ず前にくっつける
      // 続いたひらがなを途中で切ると「ください」が「くだ／さい」のように割れてしまう。
      // 語の区切りは Intl.Segmenter がひらがなの中にも入れてくるので、
      // ひらがなが続く限りは長さの上限にかかわらずつなげる
      const hiraganaRun = prev && /[ぁ-ん]$/.test(prev) && /^[ぁ-ん]/.test(seg);
      const mustJoin = prev && (
        /^[、。，．！？」』）】〕・：；ーゝ々ぁぃぅぇぉっゃゅょァィゥェォッャュョ]/.test(seg) || hiraganaRun
      );
      const joinable = mustJoin || (prev && prev.length + seg.length <= MAX && (
        // 助詞・送りがななど短いひらがなは前の語にくっつけて文節にする
        (/^[ぁ-ん]+$/.test(seg) && seg.length <= 3)
        // 続く漢字・カタカナは熟語としてまとめる
        || (/[一-龥]$/.test(prev) && /^[一-龥]+$/.test(seg))
        || (/[ァ-ヶー]$/.test(prev) && /^[ァ-ヶー]+$/.test(seg))
        // 開き括弧・数字は後ろの語と一緒にする
        || /[「『（【〔]$/.test(prev)
        || /^[0-9０-９]+$/.test(prev)
        // 「受け」＋「取って」「落ち」＋「着いて」のような複合動詞。
        // 漢字1文字＋送りがなで終わっているかたまりの直後に漢字が続く場合はつなげる
        || (/^[一-龥][ぁ-ん]{1,2}$/.test(prev) && /^[一-龥]/.test(seg))
      ));
      if (joinable) {
        units[units.length - 1] = prev + seg;
        continue;
      }
      units.push(seg);
    }
    if (units.length < 2) return text;

    // 最終行が数文字だけ残る「孤立行」を防ぐため、末尾のかたまりを
    // 4文字以上にまとめる。長くしすぎると行が大きく余るので12文字まで
    while (units.length > 1 && units[units.length - 1].length < 4) {
      const last = units.pop();
      if (units[units.length - 1].length + last.length > 12) { units.push(last); break; }
      units[units.length - 1] += last;
    }

    return units.map(u => `<span class="tg-w">${u}</span>`).join('');
  },

  // 案内1件分（駅名・入れる切符・結果）のカード。
  // 折り返しまわりの指定は css/style.css の .tg-* にまとめてある
  // （インラインの style だと、スマホ幅だけ余白を詰める調整ができないため）
  renderTicketGuideStep(title, insert, result) {
    return `
      <div class="tg-step">
        <p class="tg-step-title">${this.tgNoOrphanTail(title)}</p>
        <p><strong>入れる切符：</strong>${this.tgNoOrphanTail(insert)}</p>
        <p><strong>結果：</strong>${this.tgNoOrphanTail(result)}</p>
      </div>
    `;
  },

  // 切符の出し方ガイド本体を組み立てる
  renderTicketGuide(guide, direction) {
    if (!guide || !guide.trains || !guide.trains.length) return '';
    const e = (s) => this.escapeHtml(s);
    const trains = guide.trains;
    const firstTrain = trains[0];
    const lastTrain = trains[trains.length - 1];
    const entry = e(guide.entryStation);
    const exit = e(guide.exitStation);

    // 新幹線に乗る前の区間。在来線（普通・快速）だけなら乗車券1枚で通れるが、
    // 在来特急が含まれる場合は特急券がもう1枚必要になるため案内を分ける
    const hasBefore = guide.beforeLegs.length > 0;
    const beforeHasExpress = guide.beforeLegs.some(l => l.kind === 'limitedExpress');
    // 新幹線を降りたあとにさらに在来線区間が続くか（札幌・旭川方面など）
    const hasAfter = guide.afterLegs.length > 0;
    const finalPlace = hasAfter ? e(guide.afterLegs[guide.afterLegs.length - 1].to) : exit;

    // ── 改札での出し方（順番） ──
    let steps = '';

    if (hasBefore && !beforeHasExpress) {
      steps += this.renderTicketGuideStep(
        `最初の在来線駅（乗る時）：${e(guide.startStation)}`,
        '「乗車券」のみ（1枚）',
        '切符が出てくるので受け取ります。'
      );
      steps += this.renderTicketGuideStep(
        `${entry}（新幹線への乗換口）`,
        `「乗車券」＋「${e(this.ticketName(firstTrain))}」（2枚重ねて）`,
        '2枚とも出てくるので必ず両方受け取ります。'
      );
    } else if (hasBefore && beforeHasExpress) {
      steps += this.renderTicketGuideStep(
        `最初の駅（乗る時）：${e(guide.startStation)}`,
        '「乗車券」＋この区間の「特急券」',
        `${entry}までは在来線の特急に乗るため、この区間にも特急券が必要です。改札の通り方は駅によって異なりますので、切符をまとめて駅員さんに見せるのが確実です。`
      );
      steps += this.renderTicketGuideStep(
        `${entry}（新幹線への乗換口）`,
        `「乗車券」＋「${e(this.ticketName(firstTrain))}」（2枚重ねて）`,
        '2枚とも出てくるので必ず両方受け取ります。'
      );
    } else {
      // 行程が新幹線の駅から始まる場合（宇都宮・那須塩原など、出発駅がそのまま
      // 新幹線の駅）。この駅の改札で乗車券と特急券を一緒に入れるだけなので、
      // 「出発駅（乗車時）」の1項目にする。
      // 以前は「◆新幹線の駅から乗る場合／◆在来線の駅から乗る場合」の2通りを
      // 並べていたが、行き・帰りとも
      // 「出発駅（乗車時）→乗換駅（乗換）→到着駅（降りる時）」の
      // 一本の並びに揃える（2026-10-05）
      steps += this.renderTicketGuideStep(
        `${entry}（乗車時）`,
        `「乗車券」＋「${e(this.ticketName(firstTrain))}」（2枚重ねて）`,
        '2枚とも出てくるので必ず両方受け取ります。'
      );
    }

    guide.transfers.forEach(tr => {
      const fromLabel = e(tr.fromTrainGeneric ? '新幹線' : tr.fromTrain);
      const toLabel = e(tr.toTrainGeneric ? '新幹線' : tr.toTrain);
      steps += this.renderTicketGuideStep(
        `${e(tr.station)}（${fromLabel} → ${toLabel}乗換）`,
        'なし（改札は通りません）',
        '改札を出ずに新幹線ホーム同士を歩いて移動します。'
      );
    });

    if (hasAfter) {
      steps += this.renderTicketGuideStep(
        `${exit}（新幹線を降りる時）`,
        `「乗車券」＋「${e(this.ticketName(lastTrain))}」`,
        `ここから先は在来線に乗り換えます。改札機から戻ってきた切符は必ず受け取ってください。乗り換え改札の場所は駅によって異なりますので、駅員さんに切符をまとめて見せると確実です。`
      );
    } else {
      steps += this.renderTicketGuideStep(
        `${exit}（降りる時）`,
        `「乗車券」＋「${e(this.ticketName(lastTrain))}」（2枚重ねて）`,
        '切符は改札機に回収され、そのまま外に出られます。'
      );
    }

    const dirLabel = direction === 'return' ? '帰り' : '行き';
    return `
      <p class="tg-lead">${this.tgNoOrphanTail(`${e(dirLabel)}の行程（${e(guide.startStation)} → ${e(finalPlace)}）にあわせた案内です。券名は実際のきっぷの表記と異なる場合があります。`)}</p>
      <h3 class="tg-heading">${this.tgNoOrphanTail(hasBefore ? '在来線から新幹線の切符の出し方' : '改札での切符の出し方')}</h3>
      ${steps}
    `;
  },

  // しおり内の切符ガイドボタン（行き・帰り）を組み立てる。
  // 生成済みの HTML は state に持たせ、ボタンを押した時にモーダルへ差し込む
  buildTicketGuideButtons(outboundRoute, returnRoute) {
    const outGuide = outboundRoute ? buildTicketGuide(outboundRoute) : null;
    const retGuide = returnRoute ? buildTicketGuide(returnRoute) : null;

    this.ticketGuideHtml = {
      outbound: outGuide ? this.renderTicketGuide(outGuide, 'outbound') : '',
      return: retGuide ? this.renderTicketGuide(retGuide, 'return') : '',
    };

    // 新幹線を使わない行程（飛行機ルート等）では、案内できる改札が無いのでボタンを出さない
    if (!this.ticketGuideHtml.outbound && !this.ticketGuideHtml.return) return '';

    // .btn は inline-flex なので、文節の span をそのまま置くと
    // 1文節＝1フレックス行になって文言がバラバラに折れる。
    // span 1つにまとめて、その中で普通の行として折り返させる
    const btn = (dir, label) => `
      <button type="button" class="btn" data-ticket-guide="${dir}"
        style="padding:10px 20px; font-weight:bold; background:#fff; color:var(--color-primary); border:2px solid var(--color-primary);">
        <span class="btn-label">${label}</span>
      </button>
    `;

    // id は、モバイル幅のときにこのブロックだけを行程の末尾へ移すために使う
    // （applyMobileItineraryOrder）。PC幅・印刷では購入カードの中に残る
    return `
      <div id="ticket-guide-buttons" style="margin-top:18px; border-top:1px dashed #ddd; padding-top:16px;">
        <h4 style="margin:0 0 6px 0; font-size:1.02rem; color:#444; line-break:strict; text-wrap:balance;">👓 はじめての方へ：改札での切符の出し方</h4>
        <p style="margin:0 0 12px 0; font-size:0.92rem; color:#666; line-height:1.7; line-break:strict; text-wrap:pretty;">${this.phrasesHtml('どの改札で、|どの切符を|何枚入れるのかを、|今回の行程に|あわせて|ご案内します。')}</p>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          ${this.ticketGuideHtml.outbound ? btn('outbound', this.phrasesHtml('🚄 行きの切符の|出し方を見る')) : ''}
          ${this.ticketGuideHtml.return ? btn('return', this.phrasesHtml('🚄 帰りの切符の|出し方を見る')) : ''}
        </div>
      </div>
    `;
  },

  // ============================================================
  // 印刷用：切符の出し方ガイドを最後の1ページにまとめる
  // ============================================================
  // 画面ではモーダルで「行き」「帰り」を1つずつ読むが、紙ではそれができない。
  // そこで印刷のときだけ、同じ内容を最後のページに左右2カラムで並べる。
  // 段組みに flex / grid を使うと、段組みコンテナをページ分割できない環境で
  // 中身が丸ごと次ページへ送られるため、css 側は table / table-cell で組む
  // （.day-section-split と同じ理由。css/style.css の .tgp-* を参照）

  // A4 縦・余白 12mm/15mm（@page の指定）の印刷可能範囲を 96dpi のpxに換算した値。
  // 幅 210 - 15*2 = 180mm ≒ 680px ／ 高さ 297 - 12*2 = 273mm ≒ 1032px
  PRINT_PAGE_WIDTH_PX: 680,
  PRINT_PAGE_HEIGHT_PX: 1032,

  renderTicketGuidePrint() {
    const container = document.getElementById('print-ticket-guide');
    if (!container) return null;
    container.innerHTML = '';

    const guides = this.ticketGuideHtml || {};
    const cols = [];
    if (guides.outbound) cols.push({ label: '行き', html: guides.outbound });
    if (guides.return) cols.push({ label: '帰り', html: guides.return });
    // 新幹線を使わない行程（飛行機ルート等）では案内できる改札が無いので何も出さない
    if (!cols.length) return null;

    const single = cols.length === 1 ? ' is-single' : '';
    const section = document.createElement('section');
    section.className = 'tgp print-only';
    section.id = 'print-ticket-guide-section';
    section.innerHTML = `
      <h2 class="tgp-title">🎫 改札での切符の出し方</h2>
      <p class="tgp-note">${this.tgNoOrphanTail('どの改札で、どの切符を何枚入れるのかの案内です。迷ったときは、改札口の端にある駅員さんの窓口で、切符をまとめて見せてください。')}</p>
      <div class="tgp-inner${single}">
        ${cols.map(c => `
          <div class="tgp-col">
            <div class="tgp-col-head">${c.label}</div>
            ${c.html}
          </div>
        `).join('')}
      </div>
    `;

    // 文字サイズを決めてから本来の場所へ入れる。
    // 先に container へ入れて測ると、この時点では #step-confirmed がまだ
    // 非表示（showStep 前）で高さが0になり、必ず最大サイズが選ばれてしまう
    const fit = this.fitTicketGuidePrint(section);
    container.appendChild(section);
    return fit;
  },

  // 行程によって案内の分量が変わる（実測で片側 737〜1190文字）。
  // 文字サイズを固定すると長い行程で2ページに割れてしまうため、
  // 印刷可能範囲と同じ幅で高さを実測し、1ページに収まる中で
  // 最大の文字サイズを選ぶ。
  // 測定は body 直下の画面外で行う。しおりの表示状態に左右されず、
  // かつ .tgp-* の寸法をすべて絶対値（--tgp-fs 由来）にしてあるため、
  // ここで測った高さがそのまま紙の高さになる
  fitTicketGuidePrint(section) {
    if (!section) return null;

    // 大きい順に試し、最初に収まったものを採用する。
    // 下限の 6.5pt でも収まらない場合はそのまま使い、呼び出し側に知らせる
    const SIZES = [10, 9.5, 9, 8.5, 8, 7.5, 7, 6.5];
    // 端数・改ページ位置の丸めぶんを引いた高さを上限にする
    const budget = this.PRINT_PAGE_HEIGHT_PX - 22;

    section.classList.add('tgp-measuring');
    section.style.width = this.PRINT_PAGE_WIDTH_PX + 'px';
    document.body.appendChild(section);

    let chosen = SIZES[SIZES.length - 1];
    let height = 0;
    for (const size of SIZES) {
      section.style.setProperty('--tgp-fs', size + 'pt');
      height = section.offsetHeight;
      chosen = size;
      if (height <= budget) break;
    }

    section.remove();
    section.classList.remove('tgp-measuring');
    section.style.width = '';
    section.style.setProperty('--tgp-fs', chosen + 'pt');

    return { fontSizePt: chosen, heightPx: height, budgetPx: budget, fits: height <= budget };
  },

  // しおりを描画し直すたびにボタンは作り直されるので、そのつど貼り直す
  bindTicketGuideButtons() {
    const modal = document.getElementById('ticket-guide-modal');
    const body = document.getElementById('ticket-guide-body');
    const title = document.getElementById('ticket-guide-title');
    if (!modal || !body) return;

    document.querySelectorAll('[data-ticket-guide]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dir = btn.getAttribute('data-ticket-guide');
        const html = (this.ticketGuideHtml && this.ticketGuideHtml[dir]) || '';
        if (!html) return;
        body.innerHTML = html;
        if (title) title.textContent = dir === 'return' ? '🎫 帰りの切符の出し方' : '🎫 行きの切符の出し方';
        body.scrollTop = 0;
        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
      });
    });
  },

  bindTicketGuideModalEvents() {
    const modal = document.getElementById('ticket-guide-modal');
    const btnClose = document.getElementById('ticket-guide-modal-close');
    const backdrop = document.getElementById('ticket-guide-modal-backdrop');
    if (!modal) return;

    const closeModal = () => {
      modal.style.display = 'none';
      modal.setAttribute('aria-hidden', 'true');
    };
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (backdrop) backdrop.addEventListener('click', closeModal);
  },

  bindHowtoModalEvents() {
    const btnOpen = document.getElementById('btn-howto-open');
    const btnClose = document.getElementById('howto-modal-close');
    const backdrop = document.getElementById('howto-modal-backdrop');
    const modal = document.getElementById('howto-modal');
    
    if (btnOpen) btnOpen.addEventListener('click', () => {
      if(modal) {
        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
      }
    });
    
    const closeModal = () => {
      if(modal) {
        modal.style.display = 'none';
        modal.setAttribute('aria-hidden', 'true');
      }
    };
    
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (backdrop) backdrop.addEventListener('click', closeModal);
  },


  // 「印刷する」ボタン。紙面は常に2カラム構造で出したいので、
  // window.print() の前に並べ替えを元へ戻す。
  // 印刷が終わった後は afterprint（bindMobileItineraryOrder 側）で
  // モバイル用の並びに戻るが、afterprint を発火しない環境のために
  // ここでも保険として戻す
  bindPrintButton() {
    const btn = document.getElementById('btn-print');
    if (!btn) return;
    btn.addEventListener('click', () => {
      const qrPanel = document.getElementById('confirmed-qr-panel');
      const qrBtn = document.getElementById('btn-header-qr');
      if (qrPanel) qrPanel.hidden = true;
      if (qrBtn) qrBtn.setAttribute('aria-expanded', 'false');
      this.setMobileDayView(false);
      this.applyMobileItineraryOrder(true);
      window.print();
      setTimeout(() => this.applyMobileItineraryOrder(), 1000);
    });
  },

  resetState() {
    this.state = {
      currentStep: 'input',
      inputs: {
        departure: '',
        station1: '',
        station2: '',
        useStation: '1',
        destination: '',
        departureTime: '10:00',
        departureDate: '',
        returnTime: '19:00',
        luggagePattern: 'A',
      },
      selectedHotel: null,
      itineraries: [],
      confirmedPlan: null,
      trainChoice: { outbound: null, inbound: null },
      scheduleOptions: { outbound: null, inbound: null },
      openedInMobileDayMode: false,
      isMobileDayView: false,
      returnToMobileDay: false,
      historyReturnStep: 'input',
      historyReturnMobileDay: false,
    };
    this._inMobileSubHistory = false;
    this.clearScreenshotSlotsUI();
    this.loadSavedInputs();
    this.updateStationChoiceLabels();
    this.refreshTrainChoices();
    this.updateMobileReturnUI();
  },
};

document.addEventListener('DOMContentLoaded', () => App.init());


  // Screenshot slots logic
  const initScreenshotSlots = () => {
    for(let i=1; i<=4; i++) {
      const container = document.getElementById(`slot-container-${i}`);
      const input = document.getElementById(`upload-${i}`);
      const deleteBtn = document.getElementById(`delete-${i}`);
      if(!container) continue;

      // Click to upload
      container.addEventListener('click', (e) => {
        if(e.target === deleteBtn) return;
        input.click();
      });

      // Handle file selection
      input.addEventListener('change', (e) => {
        if(e.target.files && e.target.files[0]) {
          setSlotImage(i, e.target.files[0]);
        }
      });

      // Handle delete
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        clearSlotImage(i);
      });
      
      }

    };

    const setSlotImage = (index, file) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const slotBox = document.getElementById(`slot-container-${index}`);
      const preview = document.getElementById(`preview-${index}`);
      const content = document.getElementById(`slot-content-${index}`);
      const deleteBtn = document.getElementById(`delete-${index}`);
      
      preview.src = e.target.result;
      preview.style.display = 'block';
      content.style.display = 'none';
      deleteBtn.style.display = 'block';
      if (slotBox) slotBox.classList.add('has-image');
      
      
      App.updatePrintScreenshotsLayout();
      if (typeof App.onScreenshotChanged === 'function') {
        App.onScreenshotChanged(index, e.target.result);
      }
      if (typeof App.autoFillTimeFromScreenshot === 'function') {
        App.autoFillTimeFromScreenshot(index, e.target.result, false);
      }
    };
    reader.readAsDataURL(file);
  };

  const clearSlotImage = (index) => {
    const slotBox = document.getElementById(`slot-container-${index}`);
    const preview = document.getElementById(`preview-${index}`);
    const content = document.getElementById(`slot-content-${index}`);
    const deleteBtn = document.getElementById(`delete-${index}`);
    const input = document.getElementById(`upload-${index}`);
    
    preview.src = '';
    preview.style.display = 'none';
    content.style.display = 'block';
    deleteBtn.style.display = 'none';
    if (slotBox) slotBox.classList.remove('has-image');
    App.updatePrintScreenshotsLayout();
    input.value = ''; // Reset input
    if (typeof App.setOcrTimeStatus === 'function') {
      App.setOcrTimeStatus(index, '', '');
    }
    if (typeof App.onScreenshotCleared === 'function') {
      App.onScreenshotCleared(index);
    }
  };

  // Initialize after a short delay to ensure DOM is ready
  setTimeout(initScreenshotSlots, 100);


  