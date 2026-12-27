/**
 * ============================================================================
 * BEAT SYNC — Ultra-Fast YouTube Beat-Sync Music Visualizer
 *
 * Optimizations for silky 60fps on mobile & desktop:
 *  - Zero per-bar/per-particle ctx.shadowBlur (biggest mobile GPU killer removed)
 *  - Cached linear gradients rebuilt only on resize or color-theme change
 *  - Smart DPR cap (1.25 on mobile, 1.75 on desktop) to cut pixel fill cost
 *  - Throttled HUD meter DOM updates (~15Hz instead of 60Hz)
 *  - Throttled YouTube getCurrentTime() polling (~10Hz) with smooth interpolation
 *  - Lightweight single-pass particle constellation (no O(N^2) nested checks)
 *
 * Accuracy note:
 *  YouTube's embedded IFrame Player isolates its audio stream cross-origin,
 *  so raw AnalyserNode FFT capture is unavailable. Visuals run in a clearly
 *  labeled Simulated Time-Synced Beat mode with adjustable BPM & Tap Tempo.
 * ============================================================================
 */

(() => {
  'use strict';

  const STORAGE_KEY = 'beatsync_yt_settings_v2';

  const VISUALIZER_MODES = [
    { id: 'bars', label: 'Equalizer Bars' },
    { id: 'circular', label: 'Circular Spectrum' },
    { id: 'waveform', label: 'Audio Waveform' },
    { id: 'mirrored', label: 'Mirrored Spectrum' },
    { id: 'radial', label: 'Radial Waveform' },
    { id: 'particles', label: 'Particle Visualizer' },
    { id: 'neon', label: 'Neon Curve' },
    { id: 'terrain3d', label: '3D Terrain' },
  ];

  const COLOR_THEMES = {
    spectrum: { name: 'Spectrum', colors: ['#00f0ff', '#3b82f6', '#a855f7', '#ec4899'] },
    cybercyan: { name: 'Cyan Blue', colors: ['#00f0ff', '#0ea5e9', '#38bdf8', '#6366f1'] },
    ultraviolet: { name: 'Ultraviolet', colors: ['#c084fc', '#a855f7', '#e879f9', '#f43f5e'] },
    aurora: { name: 'Solar Aurora', colors: ['#22d3ee', '#34d399', '#60a5fa', '#818cf8'] },
    crimson: { name: 'Crimson Pulse', colors: ['#ff2a85', '#fb7185', '#f43f5e', '#a855f7'] },
    prismatic: { name: 'Prismatic', colors: ['#00f0ff', '#3b82f6', '#a855f7', '#ec4899'], cycle: true },
  };

  const BACKGROUNDS = ['obsidian', 'nebula', 'grid', 'stars', 'charcoal'];

  const DEFAULT_SETTINGS = {
    mode: 'bars',
    theme: 'spectrum',
    bg: 'obsidian',
    bpm: 124,
    sensitivity: 1.15,
    bassBoost: 1.2,
    speed: 1.0,
    volume: 85,
  };

  const NUM_BINS = 64;
  const WAVE_POINTS = 64;

  const state = {
    settings: loadSettings(),
    isPlaying: false,
    isMuted: false,
    isSeeking: false,
    controlsHidden: false,
    panelOpen: false,

    // YouTube state
    ytReady: false,
    ytLoadingPromise: null,
    ytPlayer: null,
    ytVideoId: null,
    ytDuration: 0,
    ytCachedTime: 0,
    ytLastPollMs: 0,

    // Pre-allocated typed buffers (zero GC churn per frame)
    bins: new Float32Array(NUM_BINS),
    caps: new Float32Array(NUM_BINS),
    wave: new Float32Array(WAVE_POINTS),
    energy: { bass: 0, mid: 0, treble: 0, prevBass: 0, impulse: 0 },

    // Cached gradients (invalidated on resize / theme change)
    cache: {
      barGrad: null,
      mirrorTopGrad: null,
      mirrorBotGrad: null,
      areaGrad: null,
      reflectGrad: null,
      bgGrad: null,
      paletteKey: '',
    },

    // Lightweight animation state
    rafId: null,
    lastFrameMs: 0,
    animTime: 0,
    hudTimer: 0,
    terrainTimer: 0,
    width: 1280,
    height: 720,
    dpr: 1,
    isMobile: window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768,
    particles: [],
    stars: [],
    terrainRows: [],
    shockwaves: [],
    tapTimes: [],
    beatPhaseOffset: 0,

    // Real-time Web Audio live capture state ('none' | 'mic' | 'tab')
    liveMode: 'none',
    liveStream: null,
    liveSource: null,
    liveGain: null,
    audioCtx: null,
    analyser: null,
    fftFreqData: null,
    fftTimeData: null,
    bassAvg: 0.12,
    bassPeak: 0.25,
    noiseFloor: 0.015,
    prevRawBass: 0,
    lastKickMs: 0,
    kickIntervals: [],
    detectedBpm: 0,
    tapAnchorMs: 0,

    fsIdleTimer: null,
    toastTimer: null,
  };

  const el = {
    app: document.getElementById('app'),
    canvas: document.getElementById('visualizerCanvas'),
    stage: document.getElementById('stage'),
    stageEmpty: document.getElementById('stageEmpty'),

    headerYoutubeForm: document.getElementById('headerYoutubeForm'),
    headerYoutubeInput: document.getElementById('headerYoutubeInput'),
    heroYoutubeForm: document.getElementById('heroYoutubeForm'),
    heroYoutubeInput: document.getElementById('heroYoutubeInput'),
    youtubeError: document.getElementById('youtubeError'),

    toggleControlsBtn: document.getElementById('toggleControlsBtn'),
    togglePanelBtn: document.getElementById('togglePanelBtn'),
    closePanelBtn: document.getElementById('closePanelBtn'),
    panelBackdrop: document.getElementById('panelBackdrop'),
    fullscreenBtn: document.getElementById('fullscreenBtn'),
    restoreUiBtn: document.getElementById('restoreUiBtn'),

    modeNameDisplay: document.getElementById('modeNameDisplay'),
    analysisSourceLabel: document.getElementById('analysisSourceLabel'),
    hudBpmSep: document.getElementById('hudBpmSep'),
    hudBpmLabel: document.getElementById('hudBpmLabel'),
    hudMicSyncBtn: document.getElementById('hudMicSyncBtn'),
    hudMicLabel: document.getElementById('hudMicLabel'),
    hudTabSyncBtn: document.getElementById('hudTabSyncBtn'),
    hudTabLabel: document.getElementById('hudTabLabel'),
    panelSyncStatus: document.getElementById('panelSyncStatus'),
    panelMicSyncBtn: document.getElementById('panelMicSyncBtn'),
    panelTabSyncBtn: document.getElementById('panelTabSyncBtn'),
    panelStopSyncBtn: document.getElementById('panelStopSyncBtn'),
    meterBass: document.getElementById('meterBass'),
    meterMid: document.getElementById('meterMid'),
    meterTreble: document.getElementById('meterTreble'),
    valBass: document.getElementById('valBass'),
    valMid: document.getElementById('valMid'),
    valTreble: document.getElementById('valTreble'),

    ytDock: document.getElementById('ytDock'),
    ytDockTitle: document.getElementById('ytDockTitle'),
    ytNewLinkBtn: document.getElementById('ytNewLinkBtn'),
    ytDockCollapseBtn: document.getElementById('ytDockCollapseBtn'),
    ytSyncBanner: document.getElementById('ytSyncBanner'),
    bannerSyncBtn: document.getElementById('bannerSyncBtn'),

    fsTrackTitle: document.getElementById('fsTrackTitle'),
    fsModeLabel: document.getElementById('fsModeLabel'),
    fsPrevModeBtn: document.getElementById('fsPrevModeBtn'),
    fsPlayPauseBtn: document.getElementById('fsPlayPauseBtn'),
    fsPlayIcon: document.getElementById('fsPlayIcon'),
    fsPauseIcon: document.getElementById('fsPauseIcon'),
    fsNextModeBtn: document.getElementById('fsNextModeBtn'),
    exitFullscreenBtn: document.getElementById('exitFullscreenBtn'),

    modeGrid: document.getElementById('modeGrid'),
    paletteGrid: document.getElementById('paletteGrid'),
    themeNameHint: document.getElementById('themeNameHint'),
    bgSelector: document.getElementById('bgSelector'),
    bpmSlider: document.getElementById('bpmSlider'),
    bpmVal: document.getElementById('bpmVal'),
    tapTempoBtn: document.getElementById('tapTempoBtn'),
    sensitivitySlider: document.getElementById('sensitivitySlider'),
    sensitivityVal: document.getElementById('sensitivityVal'),
    bassBoostSlider: document.getElementById('bassBoostSlider'),
    bassBoostVal: document.getElementById('bassBoostVal'),
    speedSlider: document.getElementById('speedSlider'),
    speedVal: document.getElementById('speedVal'),
    resetSettingsBtn: document.getElementById('resetSettingsBtn'),

    trackTitle: document.getElementById('trackTitle'),
    trackSubtitle: document.getElementById('trackSubtitle'),
    back10Btn: document.getElementById('back10Btn'),
    playPauseBtn: document.getElementById('playPauseBtn'),
    playIcon: document.getElementById('playIcon'),
    pauseIcon: document.getElementById('pauseIcon'),
    fwd10Btn: document.getElementById('fwd10Btn'),
    currentTime: document.getElementById('currentTime'),
    totalDuration: document.getElementById('totalDuration'),
    seekSlider: document.getElementById('seekSlider'),
    muteBtn: document.getElementById('muteBtn'),
    volHighIcon: document.getElementById('volHighIcon'),
    volMuteIcon: document.getElementById('volMuteIcon'),
    volumeSlider: document.getElementById('volumeSlider'),
    quickCycleModeBtn: document.getElementById('quickCycleModeBtn'),

    toast: document.getElementById('toast'),
  };

  // alpha: false skips expensive page-compositor alpha blending on the canvas!
  const ctx = el.canvas.getContext('2d', { alpha: false, desynchronized: true });

  /* --------------------------------------------------------------------------
   * Helpers & Settings
   * ------------------------------------------------------------------------ */

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const p = JSON.parse(raw);
      return {
        mode: VISUALIZER_MODES.some((m) => m.id === p.mode) ? p.mode : DEFAULT_SETTINGS.mode,
        theme: COLOR_THEMES[p.theme] ? p.theme : DEFAULT_SETTINGS.theme,
        bg: BACKGROUNDS.includes(p.bg) ? p.bg : DEFAULT_SETTINGS.bg,
        bpm: clamp(Math.round(Number(p.bpm) || DEFAULT_SETTINGS.bpm), 60, 180),
        sensitivity: clamp(Number(p.sensitivity) || DEFAULT_SETTINGS.sensitivity, 0.4, 2.2),
        bassBoost: clamp(Number(p.bassBoost ?? DEFAULT_SETTINGS.bassBoost), 0, 2.2),
        speed: clamp(Number(p.speed) || DEFAULT_SETTINGS.speed, 0.3, 2.2),
        volume: clamp(Math.round(Number(p.volume ?? DEFAULT_SETTINGS.volume)), 0, 100),
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings));
    } catch {
      // Ignore privacy mode storage errors
    }
  }

  function showToast(msg, isError = false) {
    el.toast.textContent = msg;
    el.toast.classList.toggle('is-error', isError);
    el.toast.classList.add('is-visible');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.toast.classList.remove('is-visible'), 2600);
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const t = Math.floor(sec);
    const m = Math.floor(t / 60);
    const s = t % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function hexToRgba(hex, alpha) {
    if (hex.startsWith('hsl(')) {
      return hex.replace('hsl(', 'hsla(').replace(')', `,${alpha})`);
    }
    const clean = hex.replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  /* --------------------------------------------------------------------------
   * YouTube IFrame Player API
   * ------------------------------------------------------------------------ */

  function extractYouTubeId(rawUrl) {
    const input = (rawUrl || '').trim();
    if (!input) return null;
    if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;

    try {
      const url = new URL(input.startsWith('http') ? input : `https://${input}`);
      const host = url.hostname.replace(/^www\./, '').toLowerCase();
      if (host === 'youtu.be') {
        const id = url.pathname.slice(1).split('/')[0];
        return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      }
      if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
        const v = url.searchParams.get('v');
        if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
        const m = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([a-zA-Z0-9_-]{11})/);
        if (m) return m[1];
      }
    } catch {
      return null;
    }
    return null;
  }

  function loadYouTubeAPI() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (state.ytLoadingPromise) return state.ytLoadingPromise;

    state.ytLoadingPromise = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      const timer = setTimeout(() => {
        state.ytLoadingPromise = null;
        reject(new Error('YouTube player timed out. Check your connection.'));
      }, 12000);

      window.onYouTubeIframeAPIReady = () => {
        clearTimeout(timer);
        if (typeof prev === 'function') prev();
        resolve();
      };

      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.async = true;
      s.onerror = () => {
        clearTimeout(timer);
        state.ytLoadingPromise = null;
        reject(new Error('Could not load YouTube IFrame API.'));
      };
      document.head.appendChild(s);
    });
    return state.ytLoadingPromise;
  }

  async function loadYouTubeVideo(rawUrl) {
    el.youtubeError.classList.add('hidden');
    const id = extractYouTubeId(rawUrl);

    if (!id) {
      el.youtubeError.textContent = 'Valid YouTube link dao (watch, youtu.be, shorts, embed).';
      el.youtubeError.classList.remove('hidden');
      el.stageEmpty.classList.remove('is-hidden');
      showToast('Invalid YouTube URL', true);
      return;
    }

    state.ytVideoId = id;
    el.headerYoutubeInput.value = rawUrl.trim();
    el.heroYoutubeInput.value = rawUrl.trim();
    el.stageEmpty.classList.add('is-hidden');
    el.ytDock.classList.remove('hidden', 'is-collapsed');
    el.ytDockTitle.textContent = 'Loading...';
    el.trackTitle.textContent = 'Loading video...';
    el.trackSubtitle.textContent = `Simulated beat sync · ${state.settings.bpm} BPM`;

    try {
      await loadYouTubeAPI();

      if (state.ytPlayer && typeof state.ytPlayer.loadVideoById === 'function') {
        state.ytPlayer.loadVideoById(id);
        state.ytCachedTime = 0;
        return;
      }

      state.ytPlayer = new window.YT.Player('youtubePlayerMount', {
        videoId: id,
        width: '100%',
        height: '100%',
        playerVars: {
          autoplay: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: (ev) => {
            state.ytReady = true;
            ev.target.setVolume(state.isMuted ? 0 : state.settings.volume);
            syncVideoInfo();
          },
          onStateChange: (ev) => {
            const YTState = window.YT.PlayerState;
            state.isPlaying = ev.data === YTState.PLAYING;
            if (state.isPlaying) syncVideoInfo();
            updatePlayIcons();
          },
          onError: () => {
            state.isPlaying = false;
            updatePlayIcons();
            el.stageEmpty.classList.remove('is-hidden');
            el.youtubeError.textContent = 'This video cannot be embedded or was removed.';
            el.youtubeError.classList.remove('hidden');
            showToast('Video cannot be played here', true);
          },
        },
      });
    } catch (err) {
      el.stageEmpty.classList.remove('is-hidden');
      el.youtubeError.textContent = err.message || 'Failed to load YouTube player.';
      el.youtubeError.classList.remove('hidden');
      showToast('Failed to load YouTube', true);
    }
  }

  function syncVideoInfo() {
    if (!state.ytPlayer || !state.ytReady) return;
    try {
      const data = state.ytPlayer.getVideoData?.();
      if (data?.title) {
        el.ytDockTitle.textContent = data.title;
        el.trackTitle.textContent = data.title;
        el.fsTrackTitle.textContent = data.title;
        el.trackSubtitle.textContent = `${data.author || 'YouTube'} · Simulated beat sync`;
      }
      const dur = state.ytPlayer.getDuration?.();
      if (Number.isFinite(dur) && dur > 0) {
        state.ytDuration = dur;
        el.totalDuration.textContent = formatTime(dur);
        el.seekSlider.max = String(dur);
      }
    } catch {
      // Safe no-op during iframe transitions
    }
  }

  function togglePlayPause() {
    if (!state.ytPlayer || !state.ytReady) {
      el.stageEmpty.classList.remove('is-hidden');
      el.heroYoutubeInput.focus();
      showToast('Paste a YouTube link first');
      return;
    }
    if (state.isPlaying) state.ytPlayer.pauseVideo();
    else state.ytPlayer.playVideo();
  }

  function seekRelative(delta) {
    if (!state.ytPlayer || !state.ytReady) return;
    const next = clamp(state.ytCachedTime + delta, 0, state.ytDuration || state.ytCachedTime + 10);
    state.ytCachedTime = next;
    state.ytPlayer.seekTo(next, true);
  }

  function updatePlayIcons() {
    el.playIcon.classList.toggle('hidden', state.isPlaying);
    el.pauseIcon.classList.toggle('hidden', !state.isPlaying);
    el.fsPlayIcon.classList.toggle('hidden', state.isPlaying);
    el.fsPauseIcon.classList.toggle('hidden', !state.isPlaying);
    el.playPauseBtn.setAttribute('aria-label', state.isPlaying ? 'Pause' : 'Play');
  }

  function applyVolume() {
    const v = state.isMuted ? 0 : state.settings.volume;
    if (state.ytPlayer && state.ytReady && typeof state.ytPlayer.setVolume === 'function') {
      state.ytPlayer.setVolume(v);
    }
    el.volumeSlider.value = String(state.settings.volume);
    el.muteBtn.setAttribute('aria-pressed', String(state.isMuted || v === 0));
    el.volHighIcon.classList.toggle('hidden', state.isMuted || v === 0);
    el.volMuteIcon.classList.toggle('hidden', !(state.isMuted || v === 0));
  }

  /* --------------------------------------------------------------------------
   * Beat Sync Envelope Engine (Smooth BPM-Synced Simulation)
   * ------------------------------------------------------------------------ */

  /* --------------------------------------------------------------------------
   * Real-Time Live Bass Sync (Web Audio API: Tab Audio / Microphone FFT)
   * ------------------------------------------------------------------------ */

  function ensureLiveAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      showToast('Web Audio API is not supported on this browser.', true);
      return false;
    }
    if (!state.audioCtx) {
      state.audioCtx = new AudioCtx();
      state.analyser = state.audioCtx.createAnalyser();
      state.analyser.fftSize = 1024;
      // Snappy response so drum kicks slam immediately without sluggish lag
      state.analyser.smoothingTimeConstant = 0.42;
      state.analyser.minDecibels = -80;
      state.analyser.maxDecibels = -10;
      state.fftFreqData = new Uint8Array(state.analyser.frequencyBinCount);
      state.fftTimeData = new Uint8Array(state.analyser.frequencyBinCount);
    }
    if (state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
    return true;
  }

  function updateSyncUI() {
    const isMic = state.liveMode === 'mic';
    const isTab = state.liveMode === 'tab';
    const isLive = isMic || isTab;

    el.hudMicSyncBtn.classList.toggle('is-active', isMic);
    el.hudMicLabel.textContent = isMic ? 'Mic Live' : 'Mic Sync';
    el.hudTabSyncBtn.classList.toggle('is-active', isTab);
    el.hudTabLabel.textContent = isTab ? 'Tab Live' : 'Tab Audio';

    el.panelMicSyncBtn.classList.toggle('is-active', isMic);
    el.panelTabSyncBtn.classList.toggle('is-active', isTab);
    el.panelStopSyncBtn.classList.toggle('hidden', !isLive);
    el.panelSyncStatus.textContent = isTab ? 'Tab Live' : isMic ? 'Mic Live' : 'Off';

    el.analysisSourceLabel.textContent = isTab
      ? 'Live Tab Audio FFT'
      : isMic
        ? 'Live Mic Bass FFT'
        : 'Simulated Sync';
    el.analysisSourceLabel.classList.toggle('is-live', isLive);
    el.analysisSourceLabel.classList.toggle('is-simulated', !isLive);
    el.hudBpmSep.classList.toggle('hidden', isLive && state.detectedBpm === 0);
    el.hudBpmLabel.classList.toggle('hidden', isLive && state.detectedBpm === 0);
    if (el.ytSyncBanner) el.ytSyncBanner.classList.toggle('hidden', isLive);
    if (el.bannerSyncBtn) {
      el.bannerSyncBtn.textContent = (!state.isMobile && navigator.mediaDevices?.getDisplayMedia)
        ? 'Tab Audio Sync'
        : 'Mic Bass Sync';
    }

    if (state.ytVideoId) {
      el.trackSubtitle.textContent = isTab
        ? 'Live tab audio bass sync'
        : isMic
          ? 'Live mic bass sync'
          : `Simulated beat sync · ${state.settings.bpm} BPM`;
    }
  }

  function stopLiveAudioSync(silent = false) {
    if (state.liveSource) {
      try { state.liveSource.disconnect(); } catch {}
      state.liveSource = null;
    }
    if (state.liveGain) {
      try { state.liveGain.disconnect(); } catch {}
      state.liveGain = null;
    }
    if (state.liveStream) {
      state.liveStream.getTracks().forEach((t) => t.stop());
      state.liveStream = null;
    }
    const wasActive = state.liveMode !== 'none';
    state.liveMode = 'none';
    state.detectedBpm = 0;
    state.kickIntervals = [];
    state.prevRawBass = 0;
    state.noiseFloor = 0.015;
    state.bassPeak = 0.25;
    el.hudBpmLabel.textContent = `${state.settings.bpm} BPM`;
    updateSyncUI();
    if (wasActive && !silent) showToast('Switched back to simulated sync');
  }

  async function startMicBassSync() {
    if (state.liveMode === 'mic') {
      stopLiveAudioSync();
      return;
    }
    if (!window.isSecureContext) {
      showToast('Mic Sync requires HTTPS (or localhost).', true);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast('Microphone API is not available in this browser.', true);
      return;
    }
    if (!ensureLiveAudioContext()) return;

    stopLiveAudioSync(true);
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          video: false,
        });
      } catch (constraintErr) {
        if (constraintErr?.name === 'OverconstrainedError' || constraintErr?.name === 'TypeError') {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        } else {
          throw constraintErr;
        }
      }
      attachLiveStream(stream, 'mic');
      showToast('Live Mic Bass Sync active!');
    } catch (err) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        showToast('Mic blocked. Allow Microphone in browser Site Settings (or open app directly).', true);
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        showToast('No microphone device found.', true);
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        showToast('Microphone is in use by another app.', true);
      } else {
        showToast(`Could not start Mic Sync (${name || 'blocked'}).`, true);
      }
    }
  }

  async function startTabAudioSync() {
    if (state.liveMode === 'tab') {
      stopLiveAudioSync();
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      showToast('Tab Audio works on desktop Chrome/Edge. Use Mic Sync on mobile.', true);
      return;
    }
    if (!ensureLiveAudioContext()) return;

    stopLiveAudioSync(true);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const audioTracks = stream.getAudioTracks();
      if (!audioTracks.length) {
        stream.getTracks().forEach((t) => t.stop());
        showToast('Please check "Share tab audio" when sharing.', true);
        return;
      }
      attachLiveStream(stream, 'tab');
      showToast('Live Tab Audio Bass Sync active!');
    } catch {
      showToast('Tab audio sharing cancelled.', true);
    }
  }

  function attachLiveStream(stream, mode) {
    state.liveStream = stream;
    state.liveMode = mode;
    state.noiseFloor = 0.015;
    state.bassPeak = 0.25;
    state.bassAvg = 0.12;
    state.prevRawBass = 0;

    // Boost quiet phone microphones before AnalyserNode (NEVER connect to destination!)
    state.liveSource = state.audioCtx.createMediaStreamSource(stream);
    state.liveGain = state.audioCtx.createGain();
    state.liveGain.gain.value = mode === 'mic' ? 2.6 : 1.15;
    state.liveSource.connect(state.liveGain);
    state.liveGain.connect(state.analyser);

    if (state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }

    stream.getAudioTracks().forEach((track) => {
      track.addEventListener('ended', () => {
        if (state.liveStream === stream) stopLiveAudioSync(true);
      });
    });
    updateSyncUI();
  }

  function updateBeatSync(dt, nowMs) {
    const { bpm, sensitivity, bassBoost, speed } = state.settings;

    // Poll YouTube currentTime at ~10Hz (not every frame!) and interpolate smoothly
    if (state.isPlaying && state.ytPlayer && state.ytReady) {
      if (nowMs - state.ytLastPollMs > 100) {
        state.ytLastPollMs = nowMs;
        try {
          const t = state.ytPlayer.getCurrentTime?.();
          if (Number.isFinite(t)) state.ytCachedTime = t;
          if (!state.ytDuration) {
            const d = state.ytPlayer.getDuration?.();
            if (Number.isFinite(d) && d > 0) {
              state.ytDuration = d;
              el.totalDuration.textContent = formatTime(d);
              el.seekSlider.max = String(d);
            }
          }
        } catch {
          // Safe fallback
        }
      } else {
        state.ytCachedTime += dt;
      }
    }

    const e = state.energy;
    e.prevBass = e.bass;

    if (state.liveMode !== 'none' && state.analyser && state.fftFreqData) {
      // REAL-TIME WEB AUDIO FFT WITH SPECTRAL FLUX KICK DETECTION & AUTO-GAIN
      state.analyser.getByteFrequencyData(state.fftFreqData);
      state.analyser.getByteTimeDomainData(state.fftTimeData);

      const fData = state.fftFreqData;
      const len = fData.length;
      const binHz = (state.audioCtx.sampleRate || 48000) / state.analyser.fftSize;

      // Wider kick-bass band (50Hz-260Hz) captures both subwoofers & phone speaker kicks
      const bassStart = Math.max(1, Math.floor(50 / binHz));
      const bassEnd = clamp(Math.round(260 / binHz), bassStart + 4, 18);
      const midEnd = clamp(Math.round(2200 / binHz), bassEnd + 6, Math.floor(len * 0.3));
      const highEnd = clamp(Math.round(12000 / binHz), midEnd + 10, Math.floor(len * 0.72));

      let bSum = 0;
      let mSum = 0;
      let hSum = 0;
      for (let i = bassStart; i < bassEnd; i++) bSum += fData[i];
      for (let i = bassEnd; i < midEnd; i++) mSum += fData[i];
      for (let i = midEnd; i < highEnd; i++) hSum += fData[i];

      const rawBass = bSum / (Math.max(1, bassEnd - bassStart) * 255);
      const rawMid = mSum / (Math.max(1, midEnd - bassEnd) * 255);
      const rawHigh = hSum / (Math.max(1, highEnd - midEnd) * 255);

      // Track only the QUIETEST ambient floor (never creep up to eat real bass!)
      if (rawBass < state.noiseFloor) {
        state.noiseFloor = state.noiseFloor * 0.85 + rawBass * 0.15;
      } else {
        state.noiseFloor = Math.min(0.05, state.noiseFloor + 0.00015);
      }
      const cleanBass = Math.max(0, rawBass - state.noiseFloor * 0.7);
      state.bassPeak = Math.max(cleanBass, state.bassPeak * 0.992, 0.16);
      const normBass = clamp(cleanBass / state.bassPeak, 0, 1.15);

      // Spectral flux detects sharp kick drum ATTACKS (even at lower phone speaker volume)
      const flux = Math.max(0, cleanBass - state.prevRawBass);
      state.prevRawBass = cleanBass;
      state.bassAvg = state.bassAvg * 0.9 + cleanBass * 0.1;

      const isKick = flux > Math.max(0.015, state.bassAvg * 0.22) &&
        cleanBass > state.bassAvg * 1.06 &&
        nowMs - state.lastKickMs > 260;

      if (isKick) {
        const gap = nowMs - state.lastKickMs;
        state.lastKickMs = nowMs;
        if (gap >= 290 && gap <= 980) {
          state.kickIntervals.push(gap);
          if (state.kickIntervals.length > 8) state.kickIntervals.shift();
          if (state.kickIntervals.length >= 3) {
            const avgGap = state.kickIntervals.reduce((a, b) => a + b, 0) / state.kickIntervals.length;
            const est = clamp(Math.round(60000 / avgGap), 60, 190);
            state.detectedBpm = est;
            el.hudBpmLabel.textContent = `${est} BPM`;
            el.hudBpmSep.classList.remove('hidden');
            el.hudBpmLabel.classList.remove('hidden');
          }
        }
        if (state.shockwaves.length < 4) {
          state.shockwaves.push({ r: 0.16, a: 0.78 });
        }
      }

      const kickBoost = isKick ? 0.36 * (0.65 + bassBoost * 0.35) : 0;
      const bTarget = clamp(normBass * sensitivity * (0.72 + bassBoost * 0.38) + kickBoost, 0, 1.15);
      const mTarget = clamp((rawMid / Math.max(0.2, state.bassPeak * 0.75)) * sensitivity * 0.95, 0, 1.1);
      const hTarget = clamp((rawHigh / Math.max(0.14, state.bassPeak * 0.55)) * sensitivity * 0.9, 0, 1.08);

      const attack = 0.78;
      const decay = clamp(dt * 11 * speed, 0.14, 0.34);
      e.bass += (bTarget - e.bass) * (bTarget > e.bass ? attack : decay);
      e.mid += (mTarget - e.mid) * (mTarget > e.mid ? 0.62 : decay);
      e.treble += (hTarget - e.treble) * (hTarget > e.treble ? 0.62 : decay);
      e.impulse = Math.max(0, e.bass - e.prevBass);

      // Logarithmically map live FFT bins into our fast 64-bin array
      const maxBin = Math.floor(len * 0.68);
      for (let i = 0; i < NUM_BINS; i++) {
        const u = i / (NUM_BINS - 1);
        const idx = clamp(Math.floor(Math.pow(maxBin, u)), 1, len - 1);
        const raw = Math.max(0, fData[idx] / 255 - state.noiseFloor * (i < 16 ? 0.6 : 0.25));
        const bandGain = i < 16 ? (1.1 + bassBoost * 0.4) / Math.max(0.45, state.bassPeak) : 1.0 + u * 0.45;
        const target = clamp(raw * sensitivity * bandGain, 0.02, 1.1);
        state.bins[i] += (target - state.bins[i]) * (target > state.bins[i] ? 0.68 : 0.24);
        if (state.bins[i] >= state.caps[i]) state.caps[i] = state.bins[i];
        else state.caps[i] = Math.max(0, state.caps[i] - dt * 0.52 * speed);
      }

      const tData = state.fftTimeData;
      for (let i = 0; i < WAVE_POINTS; i++) {
        const idx = Math.floor((i / (WAVE_POINTS - 1)) * (tData.length - 1));
        state.wave[i] = clamp(((tData[idx] - 128) / 86) * sensitivity, -1.2, 1.2);
      }
    } else {
      // SIMULATED BPM-synced fallback using jitter-free monotonic performance.now() anchor
      const t = state.isPlaying
        ? (state.tapAnchorMs > 0 ? (nowMs - state.tapAnchorMs) / 1000 : state.ytCachedTime + state.beatPhaseOffset)
        : state.animTime * 0.25;
      const beatsPerSec = bpm / 60;
      const beatPos = t * beatsPerSec;
      const beatFrac = beatPos - Math.floor(beatPos);
      const barStep = Math.floor(beatPos) % 4;

      const kick = state.isPlaying ? Math.exp(-beatFrac * 6.2) : 0.08;
      const snare = state.isPlaying && (barStep === 1 || barStep === 3) ? Math.exp(-beatFrac * 8.5) : 0;
      const offFrac = (beatPos + 0.5) - Math.floor(beatPos + 0.5);
      const hihat = state.isPlaying ? Math.exp(-offFrac * 12) * 0.72 : 0.04;
      const phrase = 0.78 + 0.22 * Math.sin(t * 0.55);

      const bassTarget = clamp((kick * (0.68 + bassBoost * 0.36)) * sensitivity * phrase, 0, 1.15);
      const midTarget = clamp((snare * 0.65 + 0.28 + 0.24 * Math.sin(t * 3.1)) * sensitivity * phrase, 0, 1.1);
      const trebleTarget = clamp((hihat * 0.75 + 0.16 + 0.2 * Math.cos(t * 6.4)) * sensitivity, 0, 1.05);

      const smooth = clamp(dt * 14 * speed, 0.12, 0.55);
      e.bass += ((state.isPlaying ? bassTarget : 0.06) - e.bass) * smooth;
      e.mid += ((state.isPlaying ? midTarget : 0.04) - e.mid) * smooth;
      e.treble += ((state.isPlaying ? trebleTarget : 0.03) - e.treble) * smooth;
      e.impulse = Math.max(0, e.bass - e.prevBass);

      if (state.isPlaying && e.impulse > 0.09 && e.bass > 0.5 && state.shockwaves.length < 4) {
        state.shockwaves.push({ r: 0.16, a: 0.65 });
      }

      for (let i = 0; i < NUM_BINS; i++) {
        const ratio = i / (NUM_BINS - 1);
        let target;
        if (state.isPlaying) {
          const b = Math.exp(-ratio * 6.2) * bassTarget;
          const m = Math.exp(-Math.pow((ratio - 0.34) * 3.8, 2)) * midTarget;
          const h = Math.exp(-Math.pow((ratio - 0.76) * 3.2, 2)) * trebleTarget;
          const ripple = 0.12 * Math.sin(t * 7.5 + i * 0.42) + 0.07 * Math.cos(t * 11.2 - i * 0.25);
          target = clamp(b + m + h + ripple, 0.03, 1.08);
        } else {
          target = 0.04 + 0.03 * Math.sin(state.animTime * 2 + i * 0.25);
        }
        state.bins[i] += (target - state.bins[i]) * (target > state.bins[i] ? 0.45 : 0.16);
        if (state.bins[i] >= state.caps[i]) state.caps[i] = state.bins[i];
        else state.caps[i] = Math.max(0, state.caps[i] - dt * 0.48 * speed);
      }

      for (let i = 0; i < WAVE_POINTS; i++) {
        const x = i / (WAVE_POINTS - 1);
        const amp = state.isPlaying ? (0.32 + kick * 0.52) * sensitivity : 0.04;
        state.wave[i] =
          (Math.sin(x * 16 + t * 9.5) * 0.62 + Math.sin(x * 34 - t * 14) * 0.38) * amp;
      }
    }

    // Rolling terrain row only when 3D mode is active
    if (state.settings.mode === 'terrain3d') {
      state.terrainTimer += dt * speed;
      if (state.terrainTimer >= 0.04) {
        state.terrainTimer = 0;
        const row = new Float32Array(28);
        for (let i = 0; i < 28; i++) row[i] = state.bins[Math.floor((i / 28) * NUM_BINS)];
        state.terrainRows.unshift(row);
        if (state.terrainRows.length > 22) state.terrainRows.pop();
      }
    }

    // Throttle DOM HUD & seek updates to ~15Hz (huge mobile perf win!)
    state.hudTimer += dt;
    if (state.hudTimer >= 0.066) {
      state.hudTimer = 0;
      const bp = clamp(Math.round(e.bass * 99), 0, 99);
      const mp = clamp(Math.round(e.mid * 99), 0, 99);
      const tp = clamp(Math.round(e.treble * 99), 0, 99);
      el.meterBass.style.transform = `scaleX(${bp / 100})`;
      el.meterMid.style.transform = `scaleX(${mp / 100})`;
      el.meterTreble.style.transform = `scaleX(${tp / 100})`;
      el.valBass.textContent = bp < 10 ? `0${bp}` : String(bp);
      el.valMid.textContent = mp < 10 ? `0${mp}` : String(mp);
      el.valTreble.textContent = tp < 10 ? `0${tp}` : String(tp);

      if (!state.isSeeking && state.ytDuration > 0) {
        el.currentTime.textContent = formatTime(state.ytCachedTime);
        el.seekSlider.value = String(clamp(state.ytCachedTime, 0, state.ytDuration));
      }
    }
  }

  /* --------------------------------------------------------------------------
   * Cached Gradients & Palettes
   * ------------------------------------------------------------------------ */

  function getPalette() {
    const theme = COLOR_THEMES[state.settings.theme] || COLOR_THEMES.spectrum;
    if (!theme.cycle) return theme.colors;
    const h = (state.animTime * 48) % 360;
    return [
      `hsl(${h},95%,58%)`,
      `hsl(${(h + 70) % 360},92%,60%)`,
      `hsl(${(h + 150) % 360},92%,62%)`,
      `hsl(${(h + 230) % 360},95%,60%)`,
    ];
  }

  function rebuildStaticGradients() {
    const { width: w, height: h } = state;
    const theme = COLOR_THEMES[state.settings.theme] || COLOR_THEMES.spectrum;
    const p = theme.colors;

    const bg = ctx.createRadialGradient(w * 0.5, h * 0.48, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.7);
    bg.addColorStop(0, '#0f1426');
    bg.addColorStop(0.55, '#070911');
    bg.addColorStop(1, '#040509');
    state.cache.bgGrad = bg;

    const bar = ctx.createLinearGradient(0, 0, w, 0);
    bar.addColorStop(0, p[0]);
    bar.addColorStop(0.35, p[1]);
    bar.addColorStop(0.7, p[2]);
    bar.addColorStop(1, p[3]);
    state.cache.barGrad = bar;

    const mTop = ctx.createLinearGradient(0, h * 0.14, 0, h * 0.5);
    mTop.addColorStop(0, p[3]);
    mTop.addColorStop(0.5, p[2]);
    mTop.addColorStop(1, p[0]);
    state.cache.mirrorTopGrad = mTop;

    const mBot = ctx.createLinearGradient(0, h * 0.5, 0, h * 0.86);
    mBot.addColorStop(0, p[0]);
    mBot.addColorStop(1, hexToRgba(p[3], 0.28));
    state.cache.mirrorBotGrad = mBot;

    const area = ctx.createLinearGradient(0, h * 0.22, 0, h * 0.78);
    area.addColorStop(0, hexToRgba(p[3], 0.42));
    area.addColorStop(0.5, hexToRgba(p[2], 0.2));
    area.addColorStop(1, hexToRgba(p[0], 0.02));
    state.cache.areaGrad = area;

    const refl = ctx.createLinearGradient(0, h * 0.72, 0, h * 0.9);
    refl.addColorStop(0, hexToRgba(p[0], 0.22));
    refl.addColorStop(1, 'rgba(0,0,0,0)');
    state.cache.reflectGrad = refl;
  }

  /* --------------------------------------------------------------------------
   * Pools & Fast Backgrounds
   * ------------------------------------------------------------------------ */

  function initPools() {
    const pCount = state.isMobile ? 56 : 85;
    state.particles = Array.from({ length: pCount }, (_, i) => ({
      x: 0.15 + Math.random() * 0.7,
      y: 0.15 + Math.random() * 0.7,
      vx: (Math.random() - 0.5) * 0.0022,
      vy: (Math.random() - 0.5) * 0.0022,
      r: 2 + Math.random() * 2.6,
      band: i % NUM_BINS,
      ci: i & 3,
    }));

    const sCount = state.isMobile ? 70 : 110;
    state.stars = Array.from({ length: sCount }, () => ({
      x: (Math.random() - 0.5) * 2,
      y: (Math.random() - 0.5) * 2,
      z: Math.random() * 1.4 + 0.15,
    }));

    state.terrainRows = Array.from({ length: 22 }, () => new Float32Array(28));
  }

  function drawBackground(palette, dt) {
    const { width: w, height: h } = state;
    const bg = state.settings.bg;
    const bass = state.energy.bass;

    if (bg === 'charcoal') {
      ctx.fillStyle = '#0c0e14';
      ctx.fillRect(0, 0, w, h);
      return;
    }

    ctx.fillStyle = state.cache.bgGrad || '#06070d';
    ctx.fillRect(0, 0, w, h);

    if (bg === 'nebula') {
      ctx.globalAlpha = 0.14 + bass * 0.14;
      ctx.fillStyle = palette[0];
      ctx.beginPath();
      ctx.arc(w * 0.25, h * 0.35, Math.min(w, h) * (0.28 + bass * 0.08), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = palette[3];
      ctx.beginPath();
      ctx.arc(w * 0.76, h * 0.62, Math.min(w, h) * (0.26 + state.energy.mid * 0.07), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    } else if (bg === 'grid') {
      const hy = h * 0.56;
      ctx.strokeStyle = hexToRgba(palette[0], 0.16 + bass * 0.12);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = -8; i <= 8; i++) {
        ctx.moveTo(w * 0.5 + i * 22, hy);
        ctx.lineTo(w * 0.5 + i * 165, h);
      }
      const scroll = (state.animTime * (0.55 + bass * 0.7) * state.settings.speed) % 1;
      for (let r = 0; r < 9; r++) {
        const p = (r + scroll) / 9;
        const y = hy + p * p * (h - hy);
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();
    } else if (bg === 'stars') {
      const cx = w * 0.5;
      const cy = h * 0.5;
      const sp = (0.3 + bass * 1.4) * state.settings.speed * dt;
      for (let i = 0; i < state.stars.length; i++) {
        const s = state.stars[i];
        s.z -= sp;
        if (s.z <= 0.08) {
          s.x = (Math.random() - 0.5) * 2;
          s.y = (Math.random() - 0.5) * 2;
          s.z = 1.5;
        }
        const sx = cx + (s.x / s.z) * w * 0.48;
        const sy = cy + (s.y / s.z) * h * 0.48;
        const size = clamp((1.6 - s.z) * 1.8, 1, 3.2);
        ctx.fillStyle = palette[i & 3];
        ctx.fillRect(sx, sy, size, size);
      }
    }
  }

  /* --------------------------------------------------------------------------
   * 8 High-Speed 60fps Visualizers (Zero Expensive Per-Shape shadowBlur!)
   * ------------------------------------------------------------------------ */

  function drawEqualizer(palette, isCycle) {
    const { width: w, height: h } = state;
    const count = state.isMobile ? 32 : w < 900 ? 44 : 64;
    const pad = Math.max(14, w * 0.05);
    const usableW = w - pad * 2;
    const gap = Math.max(2, (usableW / count) * 0.24);
    const barW = Math.max(2, (usableW - gap * (count - 1)) / count);
    const baseY = h * 0.72;
    const maxH = h * 0.46;

    ctx.fillStyle = isCycle ? palette[0] : state.cache.barGrad;
    for (let i = 0; i < count; i++) {
      const idx = Math.floor((i / count) * NUM_BINS);
      const bh = Math.max(3, state.bins[idx] * maxH);
      const x = pad + i * (barW + gap);
      if (isCycle) ctx.fillStyle = palette[Math.floor((i / count) * 3.99)];
      ctx.fillRect(x, baseY - bh, barW, bh);
    }

    // Fast glass reflection pass
    ctx.fillStyle = state.cache.reflectGrad;
    for (let i = 0; i < count; i++) {
      const idx = Math.floor((i / count) * NUM_BINS);
      const bh = Math.max(2, state.bins[idx] * maxH * 0.28);
      ctx.fillRect(pad + i * (barW + gap), baseY + 3, barW, bh);
    }

    // Crisp falling peak caps
    ctx.fillStyle = '#f8fafc';
    for (let i = 0; i < count; i++) {
      const idx = Math.floor((i / count) * NUM_BINS);
      const capY = baseY - Math.max(6, state.caps[idx] * maxH) - 4;
      ctx.fillRect(pad + i * (barW + gap), capY, barW, 2.5);
    }
  }

  function drawCircular(palette, dt) {
    const { width: w, height: h } = state;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minD = Math.min(w, h);
    const bass = state.energy.bass;
    const baseR = minD * (0.175 + bass * 0.04);
    const maxLen = minD * 0.26;
    const count = state.isMobile ? 64 : 96;
    const rot = state.animTime * 0.28 * state.settings.speed;

    // Expanding shockwaves
    ctx.lineWidth = 2;
    state.shockwaves = state.shockwaves.filter((sw) => {
      sw.r += dt * (0.48 + bass * 0.45);
      sw.a -= dt * 1.15;
      if (sw.a <= 0) return false;
      ctx.strokeStyle = hexToRgba(palette[0], sw.a * 0.6);
      ctx.beginPath();
      ctx.arc(cx, cy, sw.r * minD, 0, Math.PI * 2);
      ctx.stroke();
      return true;
    });

    // Subtle soft glow ring (single shape, super fast)
    ctx.strokeStyle = hexToRgba(palette[2], 0.24 + bass * 0.28);
    ctx.lineWidth = 10 + bass * 10;
    ctx.beginPath();
    ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
    ctx.stroke();

    // Frequency bars grouped by color (4 draw calls instead of 96!)
    ctx.lineWidth = Math.max(2, minD / 190);
    ctx.lineCap = 'round';
    for (let c = 0; c < 4; c++) {
      ctx.strokeStyle = palette[c];
      ctx.beginPath();
      for (let i = c; i < count; i += 4) {
        const half = count >> 1;
        const m = i < half ? i : count - i;
        const val = state.bins[Math.floor((m / half) * (NUM_BINS - 1))];
        const a = (i / count) * Math.PI * 2 - Math.PI / 2 + rot;
        const len = 6 + val * maxLen;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        ctx.moveTo(cx + cos * baseR, cy + sin * baseR);
        ctx.lineTo(cx + cos * (baseR + len), cy + sin * (baseR + len));
      }
      ctx.stroke();
    }

    ctx.strokeStyle = palette[0];
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, baseR - 2, 0, Math.PI * 2);
    ctx.stroke();
  }

  function drawWaveform(palette) {
    const { width: w, height: h } = state;
    const midY = h * 0.5;
    const amp = h * 0.3;

    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const layers = [
      { c: palette[3], scale: 0.72, lw: 1.8, off: -16 },
      { c: palette[2], scale: 0.88, lw: 2.2, off: 12 },
      { c: palette[0], scale: 1.0, lw: 3, off: 0 },
    ];

    for (let l = 0; l < layers.length; l++) {
      const layer = layers[l];
      ctx.strokeStyle = layer.c;
      ctx.lineWidth = layer.lw;
      ctx.beginPath();
      for (let i = 0; i < WAVE_POINTS; i++) {
        const t = i / (WAVE_POINTS - 1);
        const env = Math.sin(t * Math.PI);
        const x = t * w;
        const y = midY + (state.wave[i] * amp * layer.scale + layer.off) * env;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  function drawMirrored(palette, isCycle) {
    const { width: w, height: h } = state;
    const midY = h * 0.5;
    const cx = w * 0.5;
    const halfCount = state.isMobile ? 22 : 36;
    const pad = Math.max(14, w * 0.04);
    const halfW = w * 0.5 - pad;
    const gap = 3;
    const barW = Math.max(2, (halfW - gap * halfCount) / halfCount);
    const maxH = h * 0.36;

    ctx.fillStyle = isCycle ? palette[0] : state.cache.mirrorTopGrad;
    for (let i = 0; i < halfCount; i++) {
      const bh = Math.max(3, state.bins[Math.floor((i / halfCount) * (NUM_BINS - 1))] * maxH);
      const off = i * (barW + gap) + 2;
      if (isCycle) ctx.fillStyle = palette[Math.floor((i / halfCount) * 3.99)];
      ctx.fillRect(cx + off, midY - bh - 1, barW, bh);
      ctx.fillRect(cx - off - barW, midY - bh - 1, barW, bh);
    }

    ctx.fillStyle = isCycle ? palette[2] : state.cache.mirrorBotGrad;
    for (let i = 0; i < halfCount; i++) {
      const bh = Math.max(3, state.bins[Math.floor((i / halfCount) * (NUM_BINS - 1))] * maxH);
      const off = i * (barW + gap) + 2;
      if (isCycle) ctx.fillStyle = palette[Math.floor((i / halfCount) * 3.99)];
      ctx.fillRect(cx + off, midY + 1, barW, bh);
      ctx.fillRect(cx - off - barW, midY + 1, barW, bh);
    }
  }

  function drawRadial(palette) {
    const { width: w, height: h } = state;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const baseR = Math.min(w, h) * 0.22;
    const rot = state.animTime * 0.35 * state.settings.speed;
    const pts = WAVE_POINTS;

    for (let shell = 2; shell >= 0; shell--) {
      ctx.strokeStyle = shell === 0 ? palette[0] : hexToRgba(palette[(shell + 1) & 3], 0.5);
      ctx.lineWidth = shell === 0 ? 3 : 1.7;
      const sc = 1 + shell * 0.16 + state.energy.bass * 0.08;
      ctx.beginPath();
      for (let i = 0; i <= pts; i++) {
        const idx = i % pts;
        const a = (idx / pts) * Math.PI * 2 + rot * (shell === 1 ? -0.7 : 1);
        const r =
          baseR * sc +
          state.wave[idx] * baseR * 0.36 +
          state.bins[idx] * baseR * 0.32;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }

  function drawParticles(palette, dt) {
    const { width: w, height: h } = state;
    const bass = state.energy.bass;
    const mult = state.settings.speed * (0.9 + bass * 2.1) * dt * 60;
    const list = state.particles;
    const linkDist = state.isMobile ? 80 : 108;

    // Move particles
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const dx = p.x - 0.5;
      const dy = p.y - 0.5;
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const inv = 1 / dist;
      const nx = dx * inv;
      const ny = dy * inv;

      if (state.energy.impulse > 0.05) {
        p.vx += nx * state.energy.impulse * 0.01;
        p.vy += ny * state.energy.impulse * 0.01;
      }
      if (dist > 0.43) {
        p.vx -= nx * 0.0007;
        p.vy -= ny * 0.0007;
      }
      p.vx = (p.vx - ny * 0.00014) * 0.96;
      p.vy = (p.vy + nx * 0.00014) * 0.96;
      p.x = clamp(p.x + p.vx * mult, 0.02, 0.98);
      p.y = clamp(p.y + p.vy * mult, 0.02, 0.98);
    }

    // Light neighbor links (only checks adjacent 4 indices for O(N) speed!)
    ctx.strokeStyle = hexToRgba(palette[0], 0.2 + bass * 0.22);
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const ax = a.x * w;
      const ay = a.y * h;
      for (let k = 1; k <= 3; k++) {
        const b = list[(i + k) % list.length];
        const dx = ax - b.x * w;
        const dy = ay - b.y * h;
        if (dx * dx + dy * dy < linkDist * linkDist) {
          ctx.moveTo(ax, ay);
          ctx.lineTo(b.x * w, b.y * h);
        }
      }
    }
    ctx.stroke();

    // Draw particles grouped by color
    for (let c = 0; c < 4; c++) {
      ctx.fillStyle = palette[c];
      ctx.beginPath();
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (p.ci !== c) continue;
        const px = p.x * w;
        const py = p.y * h;
        const pr = p.r * (0.9 + state.bins[p.band] * 1.8);
        ctx.moveTo(px + pr, py);
        ctx.arc(px, py, pr, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  function drawNeonCurve(palette, isCycle) {
    const { width: w, height: h } = state;
    const padX = Math.max(18, w * 0.05);
    const usableW = w - padX * 2;
    const baseY = h * 0.78;
    const maxH = h * 0.52;

    ctx.beginPath();
    ctx.moveTo(padX, baseY);
    for (let i = 0; i < NUM_BINS; i++) {
      const x = padX + (i / (NUM_BINS - 1)) * usableW;
      const y = baseY - state.bins[i] * maxH;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w - padX, baseY);
    ctx.closePath();
    ctx.fillStyle = isCycle ? hexToRgba(palette[2], 0.25) : state.cache.areaGrad;
    ctx.fill();

    // Glowing top stroke
    ctx.beginPath();
    for (let i = 0; i < NUM_BINS; i++) {
      const x = padX + (i / (NUM_BINS - 1)) * usableW;
      const y = baseY - state.bins[i] * maxH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = isCycle ? palette[0] : state.cache.barGrad;
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, baseY);
    ctx.lineTo(w - padX, baseY);
    ctx.stroke();
  }

  function drawTerrain3D(palette) {
    const { width: w, height: h } = state;
    const rows = state.terrainRows;
    const total = rows.length;
    if (!total) return;

    const cols = rows[0].length;
    const horizonY = h * 0.26;
    const baseY = h * 0.9;
    const cx = w * 0.5;
    const minD = Math.min(w, h);

    // Simple retro horizon disc
    ctx.fillStyle = hexToRgba(palette[3], 0.24 + state.energy.bass * 0.16);
    ctx.beginPath();
    ctx.arc(cx, horizonY + minD * 0.05, minD * 0.12, 0, Math.PI * 2);
    ctx.fill();

    for (let r = total - 1; r >= 0; r--) {
      const depth = r / (total - 1);
      const persp = 1 / (1 + depth * 2.4);
      const yBase = horizonY + (baseY - horizonY) * persp;
      const rw = w * (0.3 + persp * 0.85);
      const elev = minD * 0.22 * persp;
      const row = rows[r];

      ctx.beginPath();
      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1) - 0.5;
        const idx = Math.floor(Math.abs(u) * 2 * (cols - 1));
        const x = cx + u * rw;
        const y = yBase - row[idx] * elev;
        if (c === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      ctx.lineTo(cx + rw * 0.5, h);
      ctx.lineTo(cx - rw * 0.5, h);
      ctx.closePath();
      ctx.fillStyle = '#06070d';
      ctx.fill();

      ctx.strokeStyle = hexToRgba(palette[r & 3], 0.22 + (1 - depth) * 0.78);
      ctx.lineWidth = 1 + (1 - depth) * 1.2;
      ctx.stroke();
    }
  }

  /* --------------------------------------------------------------------------
   * Render Loop & Sizing
   * ------------------------------------------------------------------------ */

  function resizeCanvas() {
    const rect = el.stage.getBoundingClientRect();
    state.isMobile = window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768;
    // Smart DPR cap keeps text/lines crisp while drastically cutting GPU fill rate on phones
    state.dpr = Math.min(window.devicePixelRatio || 1, state.isMobile ? 1.25 : 1.75);
    state.width = Math.max(1, Math.floor(rect.width));
    state.height = Math.max(1, Math.floor(rect.height));

    el.canvas.width = Math.floor(state.width * state.dpr);
    el.canvas.height = Math.floor(state.height * state.dpr);
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    rebuildStaticGradients();
  }

  function renderFrame(nowMs) {
    const dt = state.lastFrameMs ? clamp((nowMs - state.lastFrameMs) / 1000, 0.001, 0.05) : 0.016;
    state.lastFrameMs = nowMs;
    state.animTime += dt * (state.isPlaying ? 1 : 0.35);

    updateBeatSync(dt, nowMs);

    const theme = COLOR_THEMES[state.settings.theme] || COLOR_THEMES.spectrum;
    const palette = getPalette();
    const isCycle = Boolean(theme.cycle);

    drawBackground(palette, dt);

    switch (state.settings.mode) {
      case 'bars': drawEqualizer(palette, isCycle); break;
      case 'circular': drawCircular(palette, dt); break;
      case 'waveform': drawWaveform(palette); break;
      case 'mirrored': drawMirrored(palette, isCycle); break;
      case 'radial': drawRadial(palette); break;
      case 'particles': drawParticles(palette, dt); break;
      case 'neon': drawNeonCurve(palette, isCycle); break;
      case 'terrain3d': drawTerrain3D(palette); break;
      default: drawEqualizer(palette, isCycle);
    }

    state.rafId = requestAnimationFrame(renderFrame);
  }

  /* --------------------------------------------------------------------------
   * UI State Controls
   * ------------------------------------------------------------------------ */

  function setPanelOpen(open) {
    state.panelOpen = open;
    el.app.dataset.panel = open ? 'open' : 'closed';
    el.togglePanelBtn.setAttribute('aria-expanded', String(open));
  }

  function setControlsHidden(hidden) {
    state.controlsHidden = hidden;
    el.app.dataset.controls = hidden ? 'hidden' : 'visible';
    el.toggleControlsBtn.setAttribute('aria-pressed', String(hidden));
    setTimeout(resizeCanvas, 60);
  }

  function setVisualizerMode(id) {
    const found = VISUALIZER_MODES.find((m) => m.id === id);
    if (!found) return;
    state.settings.mode = id;
    saveSettings();
    el.modeNameDisplay.textContent = found.label;
    el.fsModeLabel.textContent = found.label;
    el.modeGrid.querySelectorAll('.mode-card').forEach((b) => {
      const active = b.dataset.mode === id;
      b.classList.toggle('active', active);
      b.setAttribute('aria-checked', String(active));
    });
  }

  function cycleVisualizerMode(step) {
    const idx = VISUALIZER_MODES.findIndex((m) => m.id === state.settings.mode);
    setVisualizerMode(VISUALIZER_MODES[(idx + step + VISUALIZER_MODES.length) % VISUALIZER_MODES.length].id);
  }

  function setColorTheme(id) {
    const t = COLOR_THEMES[id];
    if (!t) return;
    state.settings.theme = id;
    saveSettings();
    const rs = document.documentElement.style;
    rs.setProperty('--accent-1', t.colors[0]);
    rs.setProperty('--accent-2', t.colors[1]);
    rs.setProperty('--accent-3', t.colors[2]);
    rs.setProperty('--accent-4', t.colors[3]);
    el.themeNameHint.textContent = t.name;
    el.paletteGrid.querySelectorAll('.palette-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.theme === id);
    });
    rebuildStaticGradients();
  }

  function setBackground(id) {
    if (!BACKGROUNDS.includes(id)) return;
    state.settings.bg = id;
    saveSettings();
    el.bgSelector.querySelectorAll('.bg-btn').forEach((b) => {
      const active = b.dataset.bg === id;
      b.classList.toggle('active', active);
      b.setAttribute('aria-checked', String(active));
    });
  }

  function setBpm(val) {
    state.settings.bpm = clamp(Math.round(val), 60, 180);
    el.bpmSlider.value = String(state.settings.bpm);
    el.bpmVal.textContent = `${state.settings.bpm} BPM`;
    el.hudBpmLabel.textContent = `${state.settings.bpm} BPM`;
    saveSettings();
  }

  function handleTapTempo() {
    const now = performance.now();
    if (state.tapTimes.length && now - state.tapTimes[state.tapTimes.length - 1] > 2000) {
      state.tapTimes = [];
    }
    state.tapTimes.push(now);
    if (state.tapTimes.length > 6) state.tapTimes.shift();
    if (state.tapTimes.length >= 2) {
      let sum = 0;
      for (let i = 1; i < state.tapTimes.length; i++) sum += state.tapTimes[i] - state.tapTimes[i - 1];
      const avg = sum / (state.tapTimes.length - 1);
      if (avg > 0) setBpm(60000 / avg);
    }
    // Anchor simulated beat clock directly to performance.now() (zero poll jitter)
    state.tapAnchorMs = now;
  }

  function syncSliders() {
    setBpm(state.settings.bpm);
    el.sensitivitySlider.value = String(state.settings.sensitivity);
    el.sensitivityVal.textContent = `${state.settings.sensitivity.toFixed(2)}x`;
    el.bassBoostSlider.value = String(state.settings.bassBoost);
    el.bassBoostVal.textContent = `${state.settings.bassBoost.toFixed(2)}x`;
    el.speedSlider.value = String(state.settings.speed);
    el.speedVal.textContent = `${state.settings.speed.toFixed(2)}x`;
  }

  function resetSettings() {
    state.settings = { ...DEFAULT_SETTINGS };
    saveSettings();
    setVisualizerMode(state.settings.mode);
    setColorTheme(state.settings.theme);
    setBackground(state.settings.bg);
    syncSliders();
    applyVolume();
    showToast('Settings reset');
  }

  function enterFullscreen() {
    el.app.classList.add('is-fullscreen');
    bumpFsActivity();
    if (el.app.requestFullscreen) el.app.requestFullscreen().catch(() => {});
    else if (el.app.webkitRequestFullscreen) el.app.webkitRequestFullscreen();
    setTimeout(resizeCanvas, 60);
  }

  function exitFullscreen() {
    el.app.classList.remove('is-fullscreen', 'fs-idle');
    clearTimeout(state.fsIdleTimer);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
    setTimeout(resizeCanvas, 60);
  }

  function bumpFsActivity() {
    if (!el.app.classList.contains('is-fullscreen')) return;
    el.app.classList.remove('fs-idle');
    clearTimeout(state.fsIdleTimer);
    state.fsIdleTimer = setTimeout(() => el.app.classList.add('fs-idle'), 2400);
  }

  /* --------------------------------------------------------------------------
   * Event Binding
   * ------------------------------------------------------------------------ */

  function bindEvents() {
    let resizeRaf = null;
    window.addEventListener('resize', () => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        resizeCanvas();
      });
    });

    el.heroYoutubeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      loadYouTubeVideo(el.heroYoutubeInput.value);
    });
    el.headerYoutubeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      loadYouTubeVideo(el.headerYoutubeInput.value);
    });
    el.ytNewLinkBtn.addEventListener('click', () => {
      el.stageEmpty.classList.remove('is-hidden');
      el.heroYoutubeInput.focus();
      el.heroYoutubeInput.select();
    });
    el.ytDockCollapseBtn.addEventListener('click', () => el.ytDock.classList.toggle('is-collapsed'));

    el.togglePanelBtn.addEventListener('click', () => setPanelOpen(!state.panelOpen));
    el.closePanelBtn.addEventListener('click', () => setPanelOpen(false));
    el.panelBackdrop.addEventListener('click', () => setPanelOpen(false));

    el.toggleControlsBtn.addEventListener('click', () => setControlsHidden(!state.controlsHidden));
    el.restoreUiBtn.addEventListener('click', () => setControlsHidden(false));
    el.fullscreenBtn.addEventListener('click', enterFullscreen);
    el.exitFullscreenBtn.addEventListener('click', exitFullscreen);

    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement) {
        el.app.classList.remove('is-fullscreen', 'fs-idle');
        clearTimeout(state.fsIdleTimer);
        setTimeout(resizeCanvas, 60);
      }
    });
    ['mousemove', 'touchstart', 'pointerdown'].forEach((evt) => {
      el.stage.addEventListener(evt, bumpFsActivity, { passive: true });
    });

    el.fsPrevModeBtn.addEventListener('click', () => cycleVisualizerMode(-1));
    el.fsNextModeBtn.addEventListener('click', () => cycleVisualizerMode(1));
    el.fsPlayPauseBtn.addEventListener('click', togglePlayPause);

    el.modeGrid.addEventListener('click', (e) => {
      const b = e.target.closest('.mode-card');
      if (b) setVisualizerMode(b.dataset.mode);
    });
    el.paletteGrid.addEventListener('click', (e) => {
      const b = e.target.closest('.palette-btn');
      if (b) setColorTheme(b.dataset.theme);
    });
    el.bgSelector.addEventListener('click', (e) => {
      const b = e.target.closest('.bg-btn');
      if (b) setBackground(b.dataset.bg);
    });

    el.hudMicSyncBtn.addEventListener('click', startMicBassSync);
    el.panelMicSyncBtn.addEventListener('click', startMicBassSync);
    el.hudTabSyncBtn.addEventListener('click', startTabAudioSync);
    el.panelTabSyncBtn.addEventListener('click', startTabAudioSync);
    el.panelStopSyncBtn.addEventListener('click', () => stopLiveAudioSync(false));
    if (el.bannerSyncBtn) {
      el.bannerSyncBtn.addEventListener('click', () => {
        if (!state.isMobile && navigator.mediaDevices?.getDisplayMedia) {
          startTabAudioSync();
        } else {
          startMicBassSync();
        }
      });
    }

    el.bpmSlider.addEventListener('input', (e) => setBpm(Number(e.target.value)));
    el.tapTempoBtn.addEventListener('click', handleTapTempo);

    el.sensitivitySlider.addEventListener('input', (e) => {
      state.settings.sensitivity = parseFloat(e.target.value);
      el.sensitivityVal.textContent = `${state.settings.sensitivity.toFixed(2)}x`;
      saveSettings();
    });
    el.bassBoostSlider.addEventListener('input', (e) => {
      state.settings.bassBoost = parseFloat(e.target.value);
      el.bassBoostVal.textContent = `${state.settings.bassBoost.toFixed(2)}x`;
      saveSettings();
    });
    el.speedSlider.addEventListener('input', (e) => {
      state.settings.speed = parseFloat(e.target.value);
      el.speedVal.textContent = `${state.settings.speed.toFixed(2)}x`;
      saveSettings();
    });
    el.resetSettingsBtn.addEventListener('click', resetSettings);

    el.playPauseBtn.addEventListener('click', togglePlayPause);
    el.back10Btn.addEventListener('click', () => seekRelative(-10));
    el.fwd10Btn.addEventListener('click', () => seekRelative(10));
    el.quickCycleModeBtn.addEventListener('click', () => {
      cycleVisualizerMode(1);
      showToast(`Mode: ${VISUALIZER_MODES.find((m) => m.id === state.settings.mode)?.label}`);
    });

    el.seekSlider.addEventListener('pointerdown', () => { state.isSeeking = true; });
    el.seekSlider.addEventListener('input', () => {
      el.currentTime.textContent = formatTime(parseFloat(el.seekSlider.value));
    });
    el.seekSlider.addEventListener('change', () => {
      const target = parseFloat(el.seekSlider.value);
      if (state.ytPlayer && state.ytReady) {
        state.ytCachedTime = target;
        state.ytPlayer.seekTo(target, true);
      }
      state.isSeeking = false;
    });
    el.seekSlider.addEventListener('pointercancel', () => { state.isSeeking = false; });
    window.addEventListener('pointerup', () => { if (state.isSeeking) state.isSeeking = false; });

    el.volumeSlider.addEventListener('input', (e) => {
      state.settings.volume = parseInt(e.target.value, 10);
      if (state.settings.volume > 0) state.isMuted = false;
      saveSettings();
      applyVolume();
    });
    el.muteBtn.addEventListener('click', () => {
      state.isMuted = !state.isMuted;
      applyVolume();
    });

    document.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
      if (e.code === 'Space') { e.preventDefault(); togglePlayPause(); }
      else if (e.key === 'f' || e.key === 'F') {
        if (el.app.classList.contains('is-fullscreen')) exitFullscreen();
        else enterFullscreen();
      } else if (e.key === 'Escape') {
        if (el.app.classList.contains('is-fullscreen')) exitFullscreen();
        else if (state.panelOpen) setPanelOpen(false);
      } else if (e.key === 'h' || e.key === 'H') setControlsHidden(!state.controlsHidden);
      else if (e.key === 'm' || e.key === 'M') el.muteBtn.click();
      else if (e.key === 'ArrowRight') seekRelative(10);
      else if (e.key === 'ArrowLeft') seekRelative(-10);
      else if (e.key >= '1' && e.key <= '8') {
        const m = VISUALIZER_MODES[Number(e.key) - 1];
        if (m) setVisualizerMode(m.id);
      }
    });

    window.addEventListener('beforeunload', () => {
      if (state.rafId) cancelAnimationFrame(state.rafId);
      stopLiveAudioSync(true);
      if (state.audioCtx && state.audioCtx.state !== 'closed') {
        state.audioCtx.close().catch(() => {});
      }
    });
  }

  function init() {
    initPools();
    resizeCanvas();
    setVisualizerMode(state.settings.mode);
    setColorTheme(state.settings.theme);
    setBackground(state.settings.bg);
    syncSliders();
    applyVolume();
    updateSyncUI();
    bindEvents();
    state.rafId = requestAnimationFrame(renderFrame);
  }

  init();
})();
