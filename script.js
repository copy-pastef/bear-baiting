/**
 * ============================================================================
 * BEAT SYNC — Real-Time Music Visualizer Studio
 * Tagline: FEEL THE BEAT. SEE THE SOUND.
 *
 * Pure Vanilla JavaScript implementation featuring:
 *  - Web Audio API real-time FFT & time-domain analysis (local MP3/audio + built-in demo synth)
 *  - ID3v2 binary metadata & embedded album artwork reader (zero dependencies)
 *  - Official YouTube IFrame Player API integration with clearly labeled SIMULATED sync mode
 *  - 8 distinct HTML5 Canvas audio visualizers
 *  - 5 reactive background environments & 6 neon RGB color themes
 *  - Fullscreen Studio mode with native API + CSS fallback for iOS/iframes
 *  - Strict object-URL memory cleanup and safe DOM rendering (no raw HTML injection)
 * ============================================================================
 */

(() => {
  'use strict';

  /* --------------------------------------------------------------------------
   * 1. Configuration & Constants
   * ------------------------------------------------------------------------ */

  const STORAGE_KEY = 'beatsync_settings_v1';
  const FFT_SIZE = 2048; // High-resolution spectrum (1024 frequency bins)

  const VISUALIZER_MODES = [
    { id: 'bars', label: 'Equalizer Bars' },
    { id: 'circular', label: 'Circular Spectrum' },
    { id: 'waveform', label: 'Audio Waveform' },
    { id: 'mirrored', label: 'Mirrored Spectrum' },
    { id: 'radial', label: 'Radial Waveform' },
    { id: 'particles', label: 'Particle Visualizer' },
    { id: 'neon', label: 'Neon Frequency Spectrum' },
    { id: 'terrain3d', label: '3D-Style Audio Visualizer' },
  ];

  const COLOR_THEMES = {
    spectrum: {
      name: 'Spectrum',
      colors: ['#00f0ff', '#3b82f6', '#a855f7', '#ec4899'],
      glow: 'rgba(0, 240, 255, 0.32)',
    },
    cybercyan: {
      name: 'Cyan Blue',
      colors: ['#00f0ff', '#0ea5e9', '#38bdf8', '#6366f1'],
      glow: 'rgba(14, 165, 233, 0.34)',
    },
    ultraviolet: {
      name: 'Ultraviolet',
      colors: ['#c084fc', '#a855f7', '#e879f9', '#f43f5e'],
      glow: 'rgba(168, 85, 247, 0.34)',
    },
    aurora: {
      name: 'Solar Aurora',
      colors: ['#22d3ee', '#34d399', '#60a5fa', '#818cf8'],
      glow: 'rgba(52, 211, 153, 0.30)',
    },
    crimson: {
      name: 'Crimson Pulse',
      colors: ['#ff2a85', '#fb7185', '#f43f5e', '#a855f7'],
      glow: 'rgba(255, 42, 133, 0.34)',
    },
    prismatic: {
      name: 'Prismatic',
      colors: ['#00f0ff', '#3b82f6', '#a855f7', '#ec4899'],
      glow: 'rgba(168, 85, 247, 0.30)',
      cycle: true,
    },
  };

  const DEFAULT_SETTINGS = {
    mode: 'bars',
    theme: 'spectrum',
    bg: 'obsidian',
    sensitivity: 1.15,
    bassBoost: 1.2,
    speed: 1.0,
    volume: 0.8,
  };

  const BACKGROUNDS = ['obsidian', 'nebula', 'grid', 'stars', 'charcoal'];

  /* --------------------------------------------------------------------------
   * 2. Application State
   * ------------------------------------------------------------------------ */

  const state = {
    settings: loadSettings(),
    source: 'local', // 'local' | 'youtube'
    isDemoActive: false,
    isPlaying: false,
    isMuted: false,
    previousVolume: 0.8,
    shuffle: false,
    repeatMode: 'off', // 'off' | 'all' | 'one'
    controlsHidden: false,
    isSeeking: false,
    panelOpen: window.innerWidth > 1080,

    // Local playlist: [{ id, file, url, artUrl, title, artist, album, duration }]
    playlist: [],
    currentIndex: -1,

    // Audio analysis buffers (populated from real AnalyserNode OR clearly labeled YT simulator)
    audioCtx: null,
    analyser: null,
    mediaSource: null,
    masterGain: null,
    freqData: new Uint8Array(FFT_SIZE / 2),
    timeData: new Uint8Array(FFT_SIZE / 2),
    smoothFreq: new Float32Array(256),
    peakCaps: new Float32Array(128),

    // Live audio energy metrics (0..1)
    energy: {
      bass: 0,
      mid: 0,
      treble: 0,
      amp: 0,
      bassImpulse: 0,
      prevBass: 0,
    },

    // YouTube IFrame Player API state
    ytReady: false,
    ytLoadingPromise: null,
    ytPlayer: null,
    ytVideoId: null,
    ytTitle: 'YouTube Player',
    ytAuthor: '',
    ytDuration: 0,
    ytState: -1,

    // Visual animation state
    rafId: null,
    lastFrameTime: performance.now(),
    animTime: 0,
    width: 1280,
    height: 720,
    dpr: 1,
    particles: [],
    stars: [],
    terrainHistory: [],
    shockwaves: [],
    fsIdleTimer: null,
    toastTimer: null,
    demoTimerId: null,
    demoStep: 0,
    demoNextNoteTime: 0,
    demoOscNodes: new Set(),
    dragDepth: 0,
  };

  /* --------------------------------------------------------------------------
   * 3. DOM References
   * ------------------------------------------------------------------------ */

  const el = {
    app: document.getElementById('app'),
    audio: document.getElementById('audioElement'),
    canvas: document.getElementById('visualizerCanvas'),
    stage: document.getElementById('stage'),
    dropOverlay: document.getElementById('dropOverlay'),
    stageEmpty: document.getElementById('stageEmpty'),

    // Header
    sourceLocalBtn: document.getElementById('sourceLocalBtn'),
    sourceYoutubeBtn: document.getElementById('sourceYoutubeBtn'),
    toggleControlsBtn: document.getElementById('toggleControlsBtn'),
    togglePanelBtn: document.getElementById('togglePanelBtn'),
    fullscreenBtn: document.getElementById('fullscreenBtn'),
    restoreUiBtn: document.getElementById('restoreUiBtn'),

    // Telemetry HUD
    modeNameDisplay: document.getElementById('modeNameDisplay'),
    analysisSourceLabel: document.getElementById('analysisSourceLabel'),
    meterBass: document.getElementById('meterBass'),
    meterMid: document.getElementById('meterMid'),
    meterTreble: document.getElementById('meterTreble'),
    meterAmp: document.getElementById('meterAmp'),
    valBass: document.getElementById('valBass'),
    valMid: document.getElementById('valMid'),
    valTreble: document.getElementById('valTreble'),
    valAmp: document.getElementById('valAmp'),

    // Hero buttons
    heroUploadBtn: document.getElementById('heroUploadBtn'),
    heroDemoBtn: document.getElementById('heroDemoBtn'),

    // YouTube Dock
    ytDock: document.getElementById('ytDock'),
    ytDockTitle: document.getElementById('ytDockTitle'),
    ytDockCollapseBtn: document.getElementById('ytDockCollapseBtn'),

    // Fullscreen Studio bar
    fsStudioBar: document.getElementById('fsStudioBar'),
    fsTrackTitle: document.getElementById('fsTrackTitle'),
    fsModeLabel: document.getElementById('fsModeLabel'),
    fsPrevModeBtn: document.getElementById('fsPrevModeBtn'),
    fsPlayPauseBtn: document.getElementById('fsPlayPauseBtn'),
    fsPlayIcon: document.getElementById('fsPlayIcon'),
    fsPauseIcon: document.getElementById('fsPauseIcon'),
    fsNextModeBtn: document.getElementById('fsNextModeBtn'),
    exitFullscreenBtn: document.getElementById('exitFullscreenBtn'),

    // Sidebar Panel
    panelBackdrop: document.getElementById('panelBackdrop'),
    tabVisualizer: document.getElementById('tabVisualizer'),
    tabLibrary: document.getElementById('tabLibrary'),
    panelVisualizer: document.getElementById('panelVisualizer'),
    panelLibrary: document.getElementById('panelLibrary'),
    modeGrid: document.getElementById('modeGrid'),
    paletteGrid: document.getElementById('paletteGrid'),
    themeNameHint: document.getElementById('themeNameHint'),
    bgSelector: document.getElementById('bgSelector'),
    sensitivitySlider: document.getElementById('sensitivitySlider'),
    sensitivityVal: document.getElementById('sensitivityVal'),
    bassBoostSlider: document.getElementById('bassBoostSlider'),
    bassBoostVal: document.getElementById('bassBoostVal'),
    speedSlider: document.getElementById('speedSlider'),
    speedVal: document.getElementById('speedVal'),
    resetSettingsBtn: document.getElementById('resetSettingsBtn'),

    // YouTube Form & Playlist
    youtubeForm: document.getElementById('youtubeForm'),
    youtubeUrlInput: document.getElementById('youtubeUrlInput'),
    youtubeError: document.getElementById('youtubeError'),
    audioFileInput: document.getElementById('audioFileInput'),
    uploadFilesBtn: document.getElementById('uploadFilesBtn'),
    panelDemoBtn: document.getElementById('panelDemoBtn'),
    playlistList: document.getElementById('playlistList'),
    playlistEmpty: document.getElementById('playlistEmpty'),
    playlistCount: document.getElementById('playlistCount'),
    clearPlaylistBtn: document.getElementById('clearPlaylistBtn'),

    // Player Bar
    albumArtImg: document.getElementById('albumArtImg'),
    albumArtFallback: document.getElementById('albumArtFallback'),
    trackTitle: document.getElementById('trackTitle'),
    trackSubtitle: document.getElementById('trackSubtitle'),
    shuffleBtn: document.getElementById('shuffleBtn'),
    prevBtn: document.getElementById('prevBtn'),
    playPauseBtn: document.getElementById('playPauseBtn'),
    playIcon: document.getElementById('playIcon'),
    pauseIcon: document.getElementById('pauseIcon'),
    nextBtn: document.getElementById('nextBtn'),
    repeatBtn: document.getElementById('repeatBtn'),
    repeatOneBadge: document.getElementById('repeatOneBadge'),
    currentTime: document.getElementById('currentTime'),
    totalDuration: document.getElementById('totalDuration'),
    seekSlider: document.getElementById('seekSlider'),
    muteBtn: document.getElementById('muteBtn'),
    volHighIcon: document.getElementById('volHighIcon'),
    volMuteIcon: document.getElementById('volMuteIcon'),
    volumeSlider: document.getElementById('volumeSlider'),
    volumeVal: document.getElementById('volumeVal'),
    quickCycleModeBtn: document.getElementById('quickCycleModeBtn'),

    toast: document.getElementById('toast'),
  };

  const ctx = el.canvas.getContext('2d', { alpha: false });

  /* --------------------------------------------------------------------------
   * 4. Settings Persistence & Toast Helpers
   * ------------------------------------------------------------------------ */

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw);
      return {
        mode: VISUALIZER_MODES.some((m) => m.id === parsed.mode) ? parsed.mode : DEFAULT_SETTINGS.mode,
        theme: COLOR_THEMES[parsed.theme] ? parsed.theme : DEFAULT_SETTINGS.theme,
        bg: BACKGROUNDS.includes(parsed.bg) ? parsed.bg : DEFAULT_SETTINGS.bg,
        sensitivity: clamp(Number(parsed.sensitivity) || DEFAULT_SETTINGS.sensitivity, 0.4, 2.5),
        bassBoost: clamp(Number(parsed.bassBoost ?? DEFAULT_SETTINGS.bassBoost), 0, 2.5),
        speed: clamp(Number(parsed.speed) || DEFAULT_SETTINGS.speed, 0.3, 2.5),
        volume: clamp(Number(parsed.volume ?? DEFAULT_SETTINGS.volume), 0, 1),
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }

  function showToast(message, isError = false) {
    el.toast.textContent = message;
    el.toast.classList.toggle('is-error', isError);
    el.toast.classList.add('is-visible');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.toast.classList.remove('is-visible');
    }, 3200);
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  /* --------------------------------------------------------------------------
   * 5. Web Audio API Engine (Local Audio + Demo Synth -> Shared AnalyserNode)
   * ------------------------------------------------------------------------ */

  /**
   * Lazily initializes AudioContext, masterGain, and AnalyserNode on first user gesture
   * to comply with modern browser autoplay restrictions.
   */
  function ensureAudioGraph() {
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        showToast('Web Audio API is not supported in this browser.', true);
        return false;
      }
      state.audioCtx = new AudioCtx();
      state.analyser = state.audioCtx.createAnalyser();
      state.analyser.fftSize = FFT_SIZE;
      state.analyser.smoothingTimeConstant = 0.78;
      state.analyser.minDecibels = -92;
      state.analyser.maxDecibels = -12;

      state.masterGain = state.audioCtx.createGain();
      state.masterGain.gain.value = state.isMuted ? 0 : state.settings.volume;

      state.masterGain.connect(state.analyser);
      state.analyser.connect(state.audioCtx.destination);

      state.freqData = new Uint8Array(state.analyser.frequencyBinCount);
      state.timeData = new Uint8Array(state.analyser.frequencyBinCount);
    }

    // Create MediaElementSource exactly once per <audio> element
    if (!state.mediaSource && state.audioCtx) {
      try {
        state.mediaSource = state.audioCtx.createMediaElementSource(el.audio);
        state.mediaSource.connect(state.masterGain);
      } catch (err) {
        console.warn('Could not attach MediaElementSource:', err);
      }
    }

    if (state.audioCtx && state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {
        showToast('Click Play to unlock browser audio.', true);
      });
    }

    return true;
  }

  function applyVolumeToOutputs() {
    const effective = state.isMuted ? 0 : state.settings.volume;
    el.audio.volume = 1; // Gain is controlled by masterGain inside Web Audio graph
    if (state.masterGain && state.audioCtx) {
      state.masterGain.gain.setTargetAtTime(effective, state.audioCtx.currentTime, 0.02);
    } else {
      el.audio.volume = effective;
    }

    if (state.ytPlayer && state.ytReady && typeof state.ytPlayer.setVolume === 'function') {
      state.ytPlayer.setVolume(Math.round(effective * 100));
    }

    el.volumeSlider.value = String(state.settings.volume);
    el.volumeVal.textContent = `${Math.round(effective * 100)}%`;
    el.muteBtn.setAttribute('aria-pressed', String(state.isMuted || effective === 0));
    el.volHighIcon.classList.toggle('hidden', state.isMuted || effective === 0);
    el.volMuteIcon.classList.toggle('hidden', !(state.isMuted || effective === 0));
  }

  /* --------------------------------------------------------------------------
   * 6. Built-In Real Web Audio Synth Beat (Routed through real AnalyserNode)
   * ------------------------------------------------------------------------ */

  /**
   * Generates a real 122 BPM electronic synth groove directly through Web Audio oscillators,
   * noise buffers, and filters into masterGain -> AnalyserNode so users can experience genuine
   * FFT audio visualization immediately even before uploading an MP3 file.
   */
  function startDemoBeat() {
    stopYouTubePlayback();
    setSourceMode('local', false);

    if (!el.audio.paused) {
      el.audio.pause();
    }

    if (!ensureAudioGraph()) return;

    stopDemoBeat();
    state.isDemoActive = true;
    state.isPlaying = true;
    state.demoStep = 0;
    state.demoNextNoteTime = state.audioCtx.currentTime + 0.04;

    const bpm = 122;
    const stepDuration = 60 / bpm / 4; // 16th-note step
    const bassNotes = [55, 55, 65.41, 55, 73.42, 55, 82.41, 65.41]; // A1-based groove
    const chordNotes = [
      [220, 261.63, 329.63], // Am
      [174.61, 220, 261.63], // F
      [196.0, 246.94, 293.66], // G
      [164.81, 207.65, 246.94], // E
    ];

    const noiseBuffer = state.audioCtx.createBuffer(1, state.audioCtx.sampleRate * 0.25, state.audioCtx.sampleRate);
    const noiseData = noiseBuffer.getChannelData(0);
    for (let i = 0; i < noiseData.length; i++) {
      noiseData[i] = Math.random() * 2 - 1;
    }

    const scheduleKick = (time) => {
      const osc = state.audioCtx.createOscillator();
      const gain = state.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(155, time);
      osc.frequency.exponentialRampToValueAtTime(38, time + 0.14);
      gain.gain.setValueAtTime(0.9, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.32);
      osc.connect(gain);
      gain.connect(state.masterGain);
      osc.start(time);
      osc.stop(time + 0.34);
    };

    const scheduleClap = (time) => {
      const src = state.audioCtx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = state.audioCtx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1350, time);
      filter.Q.setValueAtTime(1.1, time);
      const gain = state.audioCtx.createGain();
      gain.gain.setValueAtTime(0.28, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(state.masterGain);
      src.start(time);
      src.stop(time + 0.17);
    };

    const scheduleHat = (time, open) => {
      const src = state.audioCtx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = state.audioCtx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.setValueAtTime(7200, time);
      const gain = state.audioCtx.createGain();
      gain.gain.setValueAtTime(open ? 0.14 : 0.08, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + (open ? 0.18 : 0.045));
      src.connect(filter);
      filter.connect(gain);
      gain.connect(state.masterGain);
      src.start(time);
      src.stop(time + (open ? 0.19 : 0.05));
    };

    const scheduleBass = (time, freq) => {
      const osc = state.audioCtx.createOscillator();
      const filter = state.audioCtx.createBiquadFilter();
      const gain = state.audioCtx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, time);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(420, time);
      filter.frequency.exponentialRampToValueAtTime(140, time + 0.18);
      filter.Q.setValueAtTime(4.5, time);
      gain.gain.setValueAtTime(0.24, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.2);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(state.masterGain);
      osc.start(time);
      osc.stop(time + 0.22);
    };

    const scheduleChord = (time, notes) => {
      notes.forEach((n) => {
        const osc = state.audioCtx.createOscillator();
        const filter = state.audioCtx.createBiquadFilter();
        const gain = state.audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(n, time);
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(1600, time);
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.linearRampToValueAtTime(0.065, time + 0.14);
        gain.gain.exponentialRampToValueAtTime(0.001, time + stepDuration * 15);
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(state.masterGain);
        osc.start(time);
        osc.stop(time + stepDuration * 15.5);
      });
    };

    const scheduleLead = (time, freq) => {
      const osc = state.audioCtx.createOscillator();
      const gain = state.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, time);
      gain.gain.setValueAtTime(0.11, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.22);
      osc.connect(gain);
      gain.connect(state.masterGain);
      osc.start(time);
      osc.stop(time + 0.24);
    };

    const arpScale = [440, 523.25, 659.25, 783.99, 659.25, 587.33, 523.25, 493.88];

    const scheduler = () => {
      if (!state.isDemoActive || !state.audioCtx) return;
      while (state.demoNextNoteTime < state.audioCtx.currentTime + 0.12) {
        const s = state.demoStep % 64;
        const barStep = s % 16;

        if (barStep % 4 === 0) scheduleKick(state.demoNextNoteTime);
        if (barStep === 4 || barStep === 12) scheduleClap(state.demoNextNoteTime);
        if (barStep % 2 === 0) scheduleHat(state.demoNextNoteTime, barStep % 4 === 2);
        if (barStep % 2 === 1) scheduleBass(state.demoNextNoteTime, bassNotes[Math.floor(s / 8) % bassNotes.length]);
        if (barStep === 0) scheduleChord(state.demoNextNoteTime, chordNotes[Math.floor(s / 16) % chordNotes.length]);
        if (s % 2 === 0) scheduleLead(state.demoNextNoteTime, arpScale[(s / 2) % arpScale.length]);

        state.demoNextNoteTime += stepDuration;
        state.demoStep++;
      }
    };

    scheduler();
    state.demoTimerId = setInterval(scheduler, 30);

    updateTrackDisplay('Neon Pulse (Demo Synth)', 'Built-In Web Audio · 122 BPM · Real-Time FFT', null);
    updateAnalysisBadge();
    updatePlayIcons();
    el.stageEmpty.classList.add('is-hidden');
    showToast('Playing real-time Web Audio demo beat');
  }

  function stopDemoBeat() {
    if (state.demoTimerId) {
      clearInterval(state.demoTimerId);
      state.demoTimerId = null;
    }
    state.isDemoActive = false;
  }

  /* --------------------------------------------------------------------------
   * 7. ID3v2 Metadata & Embedded Album Art Parser (Zero Dependencies)
   * ------------------------------------------------------------------------ */

  async function readID3Metadata(file) {
    const fallbackTitle = cleanFilename(file.name);
    const meta = { title: fallbackTitle, artist: 'Local Audio', album: '', artUrl: null };

    try {
      const slice = file.slice(0, 524288); // Inspect first 512 KB for ID3v2 tag
      const buffer = await slice.arrayBuffer();
      const view = new DataView(buffer);

      if (buffer.byteLength < 10) return meta;
      const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2));
      if (magic !== 'ID3') return meta;

      const version = view.getUint8(3);
      const tagSize = readSyncSafeInt(view, 6);
      const end = Math.min(10 + tagSize, buffer.byteLength);
      let offset = 10;

      // Skip extended header if present
      if ((view.getUint8(5) & 0x40) !== 0 && offset + 4 <= end) {
        const extSize = version === 4 ? readSyncSafeInt(view, offset) : view.getUint32(offset);
        offset += version === 4 ? extSize : extSize + 4;
      }

      while (offset + 10 <= end) {
        const frameId = String.fromCharCode(
          view.getUint8(offset),
          view.getUint8(offset + 1),
          view.getUint8(offset + 2),
          view.getUint8(offset + 3)
        );
        if (!/^[A-Z0-9]{4}$/.test(frameId)) break;

        const frameSize = version === 4 ? readSyncSafeInt(view, offset + 4) : view.getUint32(offset + 4);
        if (frameSize <= 0 || offset + 10 + frameSize > end) break;

        const frameStart = offset + 10;

        if (frameId === 'TIT2' || frameId === 'TPE1' || frameId === 'TALB') {
          const text = decodeID3Text(buffer, frameStart, frameSize);
          if (text) {
            if (frameId === 'TIT2') meta.title = text;
            if (frameId === 'TPE1') meta.artist = text;
            if (frameId === 'TALB') meta.album = text;
          }
        } else if (frameId === 'APIC' && !meta.artUrl) {
          const artBlob = extractAPIC(buffer, frameStart, frameSize);
          if (artBlob) {
            meta.artUrl = URL.createObjectURL(artBlob);
          }
        }

        offset += 10 + frameSize;
      }
    } catch {
      // Gracefully fall back to filename if file has non-standard header
    }

    return meta;
  }

  function readSyncSafeInt(view, offset) {
    return (
      ((view.getUint8(offset) & 0x7f) << 21) |
      ((view.getUint8(offset + 1) & 0x7f) << 14) |
      ((view.getUint8(offset + 2) & 0x7f) << 7) |
      (view.getUint8(offset + 3) & 0x7f)
    );
  }

  function decodeID3Text(buffer, start, size) {
    if (size <= 1) return '';
    const bytes = new Uint8Array(buffer, start, size);
    const encoding = bytes[0];
    const data = bytes.subarray(1);

    try {
      let label = 'iso-8859-1';
      if (encoding === 1) label = 'utf-16';
      else if (encoding === 2) label = 'utf-16be';
      else if (encoding === 3) label = 'utf-8';
      return new TextDecoder(label).decode(data).replace(/\0/g, '').trim();
    } catch {
      return '';
    }
  }

  function extractAPIC(buffer, start, size) {
    const bytes = new Uint8Array(buffer, start, size);
    if (bytes.length < 4) return null;
    const encoding = bytes[0];
    let p = 1;

    let mimeEnd = p;
    while (mimeEnd < bytes.length && bytes[mimeEnd] !== 0) mimeEnd++;
    const mime = new TextDecoder('ascii').decode(bytes.subarray(p, mimeEnd)) || 'image/jpeg';
    p = mimeEnd + 2; // Skip null terminator + picture type byte

    if (encoding === 1 || encoding === 2) {
      while (p + 1 < bytes.length && !(bytes[p] === 0 && bytes[p + 1] === 0)) p += 2;
      p += 2;
    } else {
      while (p < bytes.length && bytes[p] !== 0) p++;
      p += 1;
    }

    if (p >= bytes.length) return null;
    return new Blob([bytes.subarray(p)], { type: mime });
  }

  function cleanFilename(name) {
    return name.replace(/\.[^/.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Untitled Track';
  }

  /* --------------------------------------------------------------------------
   * 8. Local Audio Playlist Management (With Memory-Leak Cleanup)
   * ------------------------------------------------------------------------ */

  async function addLocalFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => {
      if (f.type && f.type.startsWith('audio/')) return true;
      return /\.(mp3|wav|ogg|m4a|flac|aac|webm)$/i.test(f.name);
    });

    if (files.length === 0) {
      showToast('Please select valid audio files (MP3, WAV, OGG, M4A, FLAC).', true);
      return;
    }

    const startNewIndex = state.playlist.length;

    for (const file of files) {
      const url = URL.createObjectURL(file);
      const meta = await readID3Metadata(file);
      const track = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        url,
        artUrl: meta.artUrl,
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        duration: 0,
      };
      state.playlist.push(track);
      probeTrackDuration(track);
    }

    renderPlaylist();
    setSourceMode('local', false);
    activatePanelTab('library');

    if (state.currentIndex === -1 || state.isDemoActive) {
      loadLocalTrack(startNewIndex, true);
    } else {
      showToast(`Added ${files.length} track${files.length > 1 ? 's' : ''} to playlist`);
    }
  }

  function probeTrackDuration(track) {
    const probe = document.createElement('audio');
    probe.preload = 'metadata';
    probe.src = track.url;
    probe.addEventListener(
      'loadedmetadata',
      () => {
        if (Number.isFinite(probe.duration)) {
          track.duration = probe.duration;
          renderPlaylist();
        }
        probe.src = '';
      },
      { once: true }
    );
    probe.addEventListener('error', () => {
      probe.src = '';
    }, { once: true });
  }

  function loadLocalTrack(index, autoPlay = true) {
    if (index < 0 || index >= state.playlist.length) return;
    stopDemoBeat();
    stopYouTubePlayback();
    setSourceMode('local', false);

    state.currentIndex = index;
    const track = state.playlist[index];

    el.audio.src = track.url;
    el.audio.load();
    applyVolumeToOutputs();

    const subParts = [track.artist || 'Local Audio'];
    if (track.album) subParts.push(track.album);
    updateTrackDisplay(track.title, subParts.join(' · '), track.artUrl);
    el.stageEmpty.classList.add('is-hidden');
    renderPlaylist();

    if (autoPlay) {
      ensureAudioGraph();
      el.audio
        .play()
        .then(() => {
          state.isPlaying = true;
          updatePlayIcons();
        })
        .catch(() => {
          state.isPlaying = false;
          updatePlayIcons();
          showToast('Tap Play to start audio playback.');
        });
    } else {
      state.isPlaying = false;
      updatePlayIcons();
    }
  }

  function revokeTrackURLs(track) {
    if (track.url) URL.revokeObjectURL(track.url);
    if (track.artUrl) URL.revokeObjectURL(track.artUrl);
  }

  function removeTrackAt(index) {
    if (index < 0 || index >= state.playlist.length) return;
    const [removed] = state.playlist.splice(index, 1);
    const wasCurrent = index === state.currentIndex;

    if (wasCurrent) {
      el.audio.pause();
      el.audio.removeAttribute('src');
      el.audio.load();
      state.isPlaying = false;
    }

    revokeTrackURLs(removed);

    if (state.playlist.length === 0) {
      state.currentIndex = -1;
      if (!state.isDemoActive && state.source === 'local') {
        updateTrackDisplay('No track loaded', 'Upload MP3 or play demo beat', null);
        el.currentTime.textContent = '0:00';
        el.totalDuration.textContent = '0:00';
        el.seekSlider.value = '0';
        el.stageEmpty.classList.remove('is-hidden');
      }
    } else if (wasCurrent) {
      const nextIdx = Math.min(index, state.playlist.length - 1);
      loadLocalTrack(nextIdx, false);
    } else if (index < state.currentIndex) {
      state.currentIndex--;
    }

    updatePlayIcons();
    renderPlaylist();
  }

  function clearPlaylist() {
    if (state.playlist.length === 0) return;
    el.audio.pause();
    el.audio.removeAttribute('src');
    el.audio.load();
    state.playlist.forEach(revokeTrackURLs);
    state.playlist = [];
    state.currentIndex = -1;
    state.isPlaying = false;
    el.currentTime.textContent = '0:00';
    el.totalDuration.textContent = '0:00';
    el.seekSlider.value = '0';
    if (!state.isDemoActive && state.source === 'local') {
      updateTrackDisplay('No track loaded', 'Upload MP3 or play demo beat', null);
      el.stageEmpty.classList.remove('is-hidden');
    }
    updatePlayIcons();
    renderPlaylist();
    showToast('Playlist cleared & memory released');
  }

  function renderPlaylist() {
    el.playlistCount.textContent = `${state.playlist.length} track${state.playlist.length === 1 ? '' : 's'}`;
    el.clearPlaylistBtn.disabled = state.playlist.length === 0;

    // Preserve empty state cleanly using safe DOM APIs
    el.playlistList.innerHTML = '';
    if (state.playlist.length === 0) {
      el.playlistList.appendChild(el.playlistEmpty);
      return;
    }

    const fragment = document.createDocumentFragment();
    state.playlist.forEach((track, idx) => {
      const li = document.createElement('li');
      li.className = `track-item${idx === state.currentIndex && !state.isDemoActive && state.source === 'local' ? ' active' : ''}`;
      li.tabIndex = 0;
      li.setAttribute('role', 'button');
      li.setAttribute('aria-label', `Play ${track.title}`);

      const artWrap = document.createElement('div');
      artWrap.className = 'track-item-art';
      if (track.artUrl) {
        const img = document.createElement('img');
        img.src = track.artUrl;
        img.alt = '';
        artWrap.appendChild(img);
      } else {
        artWrap.innerHTML =
          '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
      }

      const info = document.createElement('div');
      info.className = 'track-item-info';

      const title = document.createElement('div');
      title.className = 'track-item-title';
      title.textContent = track.title;

      const sub = document.createElement('div');
      sub.className = 'track-item-sub';
      sub.textContent = track.artist || 'Local Audio';

      info.appendChild(title);
      info.appendChild(sub);

      const dur = document.createElement('span');
      dur.className = 'track-item-dur';
      dur.textContent = track.duration > 0 ? formatTime(track.duration) : '--:--';

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'track-remove-btn';
      removeBtn.title = 'Remove track';
      removeBtn.setAttribute('aria-label', `Remove ${track.title}`);
      removeBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeTrackAt(idx);
      });

      li.addEventListener('click', () => loadLocalTrack(idx, true));
      li.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          loadLocalTrack(idx, true);
        }
      });

      li.appendChild(artWrap);
      li.appendChild(info);
      li.appendChild(dur);
      li.appendChild(removeBtn);
      fragment.appendChild(li);
    });

    el.playlistList.appendChild(fragment);
  }

  /* --------------------------------------------------------------------------
   * 9. Official YouTube IFrame Player API Integration (Simulated Sync Mode)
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
        const vParam = url.searchParams.get('v');
        if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;

        const pathMatch = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([a-zA-Z0-9_-]{11})/);
        if (pathMatch) return pathMatch[1];
      }
    } catch {
      return null;
    }

    return null;
  }

  function loadYouTubeIframeAPI() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (state.ytLoadingPromise) return state.ytLoadingPromise;

    state.ytLoadingPromise = new Promise((resolve, reject) => {
      const prevCallback = window.onYouTubeIframeAPIReady;
      const timer = setTimeout(() => {
        reject(new Error('YouTube API timed out. Check your internet connection.'));
      }, 12000);

      window.onYouTubeIframeAPIReady = () => {
        clearTimeout(timer);
        if (typeof prevCallback === 'function') prevCallback();
        resolve();
      };

      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => {
        clearTimeout(timer);
        state.ytLoadingPromise = null;
        reject(new Error('Could not load YouTube IFrame Player API.'));
      };
      document.head.appendChild(script);
    });

    return state.ytLoadingPromise;
  }

  async function loadYouTubeVideo(rawUrl) {
    el.youtubeError.classList.add('hidden');
    const videoId = extractYouTubeId(rawUrl);

    if (!videoId) {
      el.youtubeError.textContent = 'Enter a valid YouTube URL (watch, youtu.be, shorts, or embed).';
      el.youtubeError.classList.remove('hidden');
      return;
    }

    stopDemoBeat();
    if (!el.audio.paused) el.audio.pause();

    state.ytVideoId = videoId;
    setSourceMode('youtube', true);
    el.ytDock.classList.remove('hidden');
    el.stageEmpty.classList.add('is-hidden');
    el.ytDockTitle.textContent = 'Loading YouTube video...';
    updateTrackDisplay('Loading YouTube...', 'YouTube IFrame · Simulated Sync', null);

    try {
      await loadYouTubeIframeAPI();

      if (state.ytPlayer && typeof state.ytPlayer.loadVideoById === 'function') {
        state.ytPlayer.loadVideoById(videoId);
        return;
      }

      state.ytPlayer = new window.YT.Player('youtubePlayerMount', {
        videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          autoplay: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: (event) => {
            state.ytReady = true;
            event.target.setVolume(Math.round((state.isMuted ? 0 : state.settings.volume) * 100));
            syncYouTubeVideoInfo();
          },
          onStateChange: (event) => {
            state.ytState = event.data;
            const YTState = window.YT.PlayerState;
            if (event.data === YTState.PLAYING) {
              state.isPlaying = true;
              syncYouTubeVideoInfo();
            } else if (event.data === YTState.PAUSED || event.data === YTState.ENDED) {
              state.isPlaying = false;
            }
            updatePlayIcons();
          },
          onError: () => {
            el.youtubeError.textContent = 'This YouTube video cannot be embedded or was removed.';
            el.youtubeError.classList.remove('hidden');
            state.isPlaying = false;
            updatePlayIcons();
            showToast('YouTube embed playback error', true);
          },
        },
      });
    } catch (err) {
      el.youtubeError.textContent = err.message || 'Failed to initialize YouTube player.';
      el.youtubeError.classList.remove('hidden');
      showToast('Failed to load YouTube player', true);
    }
  }

  function syncYouTubeVideoInfo() {
    if (!state.ytPlayer || !state.ytReady) return;
    try {
      const data = state.ytPlayer.getVideoData?.();
      if (data && data.title) {
        state.ytTitle = data.title;
        state.ytAuthor = data.author || 'YouTube';
        el.ytDockTitle.textContent = data.title;
        updateTrackDisplay(
          data.title,
          `${state.ytAuthor} · Simulated Sync (not AnalyserNode)`,
          null
        );
      }
      const dur = state.ytPlayer.getDuration?.();
      if (Number.isFinite(dur) && dur > 0) {
        state.ytDuration = dur;
        el.totalDuration.textContent = formatTime(dur);
      }
    } catch {
      // Ignore cross-origin timing glitches before player initializes
    }
  }

  function stopYouTubePlayback() {
    if (state.ytPlayer && state.ytReady && typeof state.ytPlayer.pauseVideo === 'function') {
      try {
        state.ytPlayer.pauseVideo();
      } catch {
        // Safe no-op
      }
    }
  }

  /* --------------------------------------------------------------------------
   * 10. Source Mode & Transport Controls
   * ------------------------------------------------------------------------ */

  function setSourceMode(mode, openPanelTab = false) {
    state.source = mode;
    el.app.dataset.source = mode;

    el.sourceLocalBtn.classList.toggle('active', mode === 'local');
    el.sourceLocalBtn.setAttribute('aria-pressed', String(mode === 'local'));
    el.sourceYoutubeBtn.classList.toggle('active', mode === 'youtube');
    el.sourceYoutubeBtn.setAttribute('aria-pressed', String(mode === 'youtube'));

    el.ytDock.classList.toggle('hidden', mode !== 'youtube' || !state.ytVideoId);
    updateAnalysisBadge();

    if (openPanelTab) {
      activatePanelTab('library');
      if (window.innerWidth <= 1080) {
        setPanelOpen(true);
      }
    }
  }

  function updateAnalysisBadge() {
    if (state.source === 'youtube') {
      el.analysisSourceLabel.textContent = 'Simulated · YouTube IFrame';
      el.analysisSourceLabel.classList.add('is-simulated');
    } else {
      el.analysisSourceLabel.textContent = state.isDemoActive ? 'Web Audio FFT · Demo Synth' : 'Web Audio FFT';
      el.analysisSourceLabel.classList.remove('is-simulated');
    }
  }

  function updateTrackDisplay(title, subtitle, artUrl) {
    el.trackTitle.textContent = title;
    el.trackSubtitle.textContent = subtitle;
    el.fsTrackTitle.textContent = title;

    if (artUrl) {
      el.albumArtImg.src = artUrl;
      el.albumArtImg.classList.remove('hidden');
      el.albumArtFallback.classList.add('hidden');
    } else {
      el.albumArtImg.removeAttribute('src');
      el.albumArtImg.classList.add('hidden');
      el.albumArtFallback.classList.remove('hidden');
    }
  }

  function updatePlayIcons() {
    el.playIcon.classList.toggle('hidden', state.isPlaying);
    el.pauseIcon.classList.toggle('hidden', !state.isPlaying);
    el.fsPlayIcon.classList.toggle('hidden', state.isPlaying);
    el.fsPauseIcon.classList.toggle('hidden', !state.isPlaying);
    el.playPauseBtn.setAttribute('aria-label', state.isPlaying ? 'Pause' : 'Play');
  }

  function togglePlayPause() {
    if (state.source === 'youtube') {
      if (!state.ytPlayer || !state.ytReady) {
        activatePanelTab('library');
        el.youtubeUrlInput.focus();
        showToast('Paste a YouTube URL to load a video.');
        return;
      }
      if (state.isPlaying) {
        state.ytPlayer.pauseVideo();
      } else {
        state.ytPlayer.playVideo();
      }
      return;
    }

    if (state.isDemoActive) {
      stopDemoBeat();
      state.isPlaying = false;
      updatePlayIcons();
      updateAnalysisBadge();
      return;
    }

    if (state.currentIndex === -1) {
      if (state.playlist.length > 0) {
        loadLocalTrack(0, true);
      } else {
        startDemoBeat();
      }
      return;
    }

    ensureAudioGraph();
    if (el.audio.paused) {
      el.audio
        .play()
        .then(() => {
          state.isPlaying = true;
          updatePlayIcons();
          el.stageEmpty.classList.add('is-hidden');
        })
        .catch(() => showToast('Playback blocked. Click Play again.', true));
    } else {
      el.audio.pause();
      state.isPlaying = false;
      updatePlayIcons();
    }
  }

  function playNextTrack() {
    if (state.source === 'youtube' || state.playlist.length === 0) return;
    if (state.shuffle && state.playlist.length > 1) {
      let nextIdx;
      do {
        nextIdx = Math.floor(Math.random() * state.playlist.length);
      } while (nextIdx === state.currentIndex);
      loadLocalTrack(nextIdx, true);
      return;
    }
    const nextIdx = (state.currentIndex + 1) % state.playlist.length;
    loadLocalTrack(nextIdx, true);
  }

  function playPrevTrack() {
    if (state.source === 'youtube' || state.playlist.length === 0) return;
    if (el.audio.currentTime > 3) {
      el.audio.currentTime = 0;
      return;
    }
    const prevIdx = (state.currentIndex - 1 + state.playlist.length) % state.playlist.length;
    loadLocalTrack(prevIdx, true);
  }

  /* --------------------------------------------------------------------------
   * 11. UI State Helpers (Tabs, Theme, Modes, Fullscreen Studio)
   * ------------------------------------------------------------------------ */

  function activatePanelTab(tab) {
    const isVis = tab === 'visualizer';
    el.tabVisualizer.classList.toggle('active', isVis);
    el.tabVisualizer.setAttribute('aria-selected', String(isVis));
    el.panelVisualizer.classList.toggle('active', isVis);

    el.tabLibrary.classList.toggle('active', !isVis);
    el.tabLibrary.setAttribute('aria-selected', String(!isVis));
    el.panelLibrary.classList.toggle('active', !isVis);
  }

  function setPanelOpen(open) {
    state.panelOpen = open;
    el.app.dataset.panel = open ? 'open' : 'closed';
    el.togglePanelBtn.setAttribute('aria-expanded', String(open));
    // Re-measure canvas smoothly after panel transition settles
    setTimeout(resizeCanvas, 280);
  }

  function setControlsHidden(hidden) {
    state.controlsHidden = hidden;
    el.app.dataset.controls = hidden ? 'hidden' : 'visible';
    el.toggleControlsBtn.setAttribute('aria-pressed', String(hidden));
    setTimeout(resizeCanvas, 260);
  }

  function setVisualizerMode(modeId) {
    const modeObj = VISUALIZER_MODES.find((m) => m.id === modeId);
    if (!modeObj) return;
    state.settings.mode = modeId;
    saveSettings();

    el.modeNameDisplay.textContent = modeObj.label;
    el.fsModeLabel.textContent = modeObj.label;

    el.modeGrid.querySelectorAll('.mode-card').forEach((btn) => {
      const active = btn.dataset.mode === modeId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });
  }

  function cycleVisualizerMode(step = 1) {
    const idx = VISUALIZER_MODES.findIndex((m) => m.id === state.settings.mode);
    const nextIdx = (idx + step + VISUALIZER_MODES.length) % VISUALIZER_MODES.length;
    setVisualizerMode(VISUALIZER_MODES[nextIdx].id);
  }

  function setColorTheme(themeId) {
    const theme = COLOR_THEMES[themeId];
    if (!theme) return;
    state.settings.theme = themeId;
    saveSettings();

    const root = document.documentElement.style;
    root.setProperty('--accent-1', theme.colors[0]);
    root.setProperty('--accent-2', theme.colors[1]);
    root.setProperty('--accent-3', theme.colors[2]);
    root.setProperty('--accent-4', theme.colors[3]);
    root.setProperty('--accent-glow', theme.glow);
    el.themeNameHint.textContent = theme.name;

    el.paletteGrid.querySelectorAll('.palette-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.theme === themeId);
    });
  }

  function setBackgroundMode(bgId) {
    if (!BACKGROUNDS.includes(bgId)) return;
    state.settings.bg = bgId;
    saveSettings();

    el.bgSelector.querySelectorAll('.bg-btn').forEach((btn) => {
      const active = btn.dataset.bg === bgId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });
  }

  function syncTuningSliders() {
    el.sensitivitySlider.value = String(state.settings.sensitivity);
    el.sensitivityVal.textContent = `${state.settings.sensitivity.toFixed(2)}x`;
    el.bassBoostSlider.value = String(state.settings.bassBoost);
    el.bassBoostVal.textContent = `${state.settings.bassBoost.toFixed(2)}x`;
    el.speedSlider.value = String(state.settings.speed);
    el.speedVal.textContent = `${state.settings.speed.toFixed(2)}x`;
  }

  function resetAllSettings() {
    state.settings = { ...DEFAULT_SETTINGS };
    saveSettings();
    setVisualizerMode(state.settings.mode);
    setColorTheme(state.settings.theme);
    setBackgroundMode(state.settings.bg);
    syncTuningSliders();
    applyVolumeToOutputs();
    showToast('Visualizer settings reset to defaults');
  }

  function enterFullscreenStudio() {
    el.app.classList.add('is-fullscreen');
    bumpFullscreenActivity();
    const target = el.app;
    if (target.requestFullscreen) {
      target.requestFullscreen().catch(() => {
        // Fallback CSS fullscreen already applied (handles iOS Safari & strict iframes)
      });
    } else if (target.webkitRequestFullscreen) {
      target.webkitRequestFullscreen();
    }
    setTimeout(resizeCanvas, 80);
  }

  function exitFullscreenStudio() {
    el.app.classList.remove('is-fullscreen', 'fs-idle');
    clearTimeout(state.fsIdleTimer);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else if (document.webkitFullscreenElement) {
      document.webkitExitFullscreen();
    }
    setTimeout(resizeCanvas, 80);
  }

  function bumpFullscreenActivity() {
    if (!el.app.classList.contains('is-fullscreen')) return;
    el.app.classList.remove('fs-idle');
    clearTimeout(state.fsIdleTimer);
    state.fsIdleTimer = setTimeout(() => {
      el.app.classList.add('fs-idle');
    }, 2600);
  }

  /* --------------------------------------------------------------------------
   * 12. Real-Time Audio Analysis + Honest YouTube Simulated Envelope
   * ------------------------------------------------------------------------ */

  function updateAudioAnalysis(dt) {
    const { sensitivity, bassBoost, speed } = state.settings;
    const isUsingRealFFT = state.source === 'local' && state.analyser && (state.isPlaying || state.isDemoActive);

    if (isUsingRealFFT) {
      // Real-time Web Audio API analysis
      state.analyser.getByteFrequencyData(state.freqData);
      state.analyser.getByteTimeDomainData(state.timeData);
    } else if (state.source === 'youtube' && state.isPlaying && state.ytPlayer && state.ytReady) {
      // Explicitly SIMULATED animation envelope driven by YouTube player state & elapsed time.
      // YouTube's embedded iframe does not expose its raw audio stream to AnalyserNode.
      let t = state.animTime;
      try {
        const ct = state.ytPlayer.getCurrentTime?.();
        if (Number.isFinite(ct)) t = ct;
      } catch {
        // Keep monotonic fallback
      }
      const n = state.freqData.length;
      const beatPulse = Math.pow(Math.max(0, Math.sin(t * Math.PI * 2.15)), 4);
      const subWave = 0.5 + 0.5 * Math.sin(t * 1.4);

      for (let i = 0; i < n; i++) {
        const ratio = i / n;
        const bassEnv = Math.exp(-ratio * 9.5) * (0.55 + 0.45 * beatPulse);
        const midEnv = Math.exp(-Math.pow((ratio - 0.16) * 6.5, 2)) * (0.35 + 0.55 * (0.5 + 0.5 * Math.sin(t * 4.2 + i * 0.18)));
        const highEnv = Math.exp(-Math.pow((ratio - 0.42) * 3.8, 2)) * (0.2 + 0.45 * (0.5 + 0.5 * Math.cos(t * 7.5 + i * 0.31)));
        const ripple = 0.14 * Math.sin(t * 8.4 + i * 0.25) + 0.08 * subWave;
        state.freqData[i] = clamp(Math.round((bassEnv + midEnv + highEnv + ripple) * 215), 0, 255);

        const wave =
          Math.sin(ratio * 28 + t * 11) * (0.32 + 0.35 * beatPulse) +
          Math.sin(ratio * 64 - t * 17) * 0.18;
        state.timeData[i] = clamp(Math.round(128 + wave * 90), 0, 255);
      }
    } else {
      // Gentle calm idle breathing when paused (clearly quiet, near zero energy)
      const n = state.freqData.length;
      for (let i = 0; i < n; i++) {
        state.freqData[i] = Math.max(0, Math.floor(state.freqData[i] * 0.86));
        const targetTime = 128 + Math.sin(state.animTime * 1.8 + i * 0.04) * 2.5;
        state.timeData[i] += (targetTime - state.timeData[i]) * 0.16;
      }
    }

    // Compute bass, mid, treble, and overall amplitude
    const len = state.freqData.length;
    const bassEnd = Math.max(4, Math.floor(len * 0.045)); // ~20Hz - 950Hz weighted
    const midEnd = Math.max(bassEnd + 8, Math.floor(len * 0.22));
    const trebleEnd = Math.floor(len * 0.62);

    let bassSum = 0;
    let midSum = 0;
    let trebleSum = 0;
    for (let i = 0; i < bassEnd; i++) bassSum += state.freqData[i];
    for (let i = bassEnd; i < midEnd; i++) midSum += state.freqData[i];
    for (let i = midEnd; i < trebleEnd; i++) trebleSum += state.freqData[i];

    const rawBass = (bassSum / (bassEnd * 255)) * sensitivity * (0.6 + bassBoost * 0.48);
    const rawMid = (midSum / ((midEnd - bassEnd) * 255)) * sensitivity;
    const rawTreble = (trebleSum / ((trebleEnd - midEnd) * 255)) * sensitivity;

    let timeDevSum = 0;
    for (let i = 0; i < len; i += 2) {
      timeDevSum += Math.abs(state.timeData[i] - 128);
    }
    const rawAmp = (timeDevSum / ((len / 2) * 90)) * sensitivity;

    const e = state.energy;
    const smoothRate = clamp(dt * 12 * speed, 0.08, 0.65);
    e.prevBass = e.bass;
    e.bass = e.bass + (clamp(rawBass, 0, 1.4) - e.bass) * smoothRate;
    e.mid = e.mid + (clamp(rawMid, 0, 1.3) - e.mid) * smoothRate;
    e.treble = e.treble + (clamp(rawTreble, 0, 1.3) - e.treble) * smoothRate;
    e.amp = e.amp + (clamp(rawAmp, 0, 1.3) - e.amp) * smoothRate;
    e.bassImpulse = Math.max(0, e.bass - e.prevBass);

    // Spawn radial shockwave ring on punchy bass transients
    if (e.bassImpulse > 0.095 && e.bass > 0.45 && state.shockwaves.length < 6) {
      state.shockwaves.push({ radius: 0.14, alpha: 0.72, weight: 2.5 + e.bass * 2 });
    }

    // Build logarithmically spaced 256-bin smoothed spectrum for crisp musical spacing
    const minIdx = 1;
    const maxIdx = Math.floor(len * 0.72);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      const logPos = minIdx * Math.pow(maxIdx / minIdx, t);
      const idx0 = Math.floor(logPos);
      const idx1 = Math.min(len - 1, idx0 + 1);
      const frac = logPos - idx0;
      const raw = (state.freqData[idx0] * (1 - frac) + state.freqData[idx1] * frac) / 255;

      // Apply musical bass boost weighting on low bins + sensitivity
      const bandBoost = i < 48 ? 1 + (1 - i / 48) * bassBoost * 0.45 : 1 + (i / 256) * 0.3;
      const target = clamp(raw * sensitivity * bandBoost, 0, 1.15);
      const rate = target > state.smoothFreq[i] ? clamp(dt * 22 * speed, 0.2, 0.85) : clamp(dt * 7.5 * speed, 0.08, 0.38);
      state.smoothFreq[i] += (target - state.smoothFreq[i]) * rate;

      if (i < 128) {
        if (state.smoothFreq[i] >= state.peakCaps[i]) {
          state.peakCaps[i] = state.smoothFreq[i];
        } else {
          state.peakCaps[i] = Math.max(0, state.peakCaps[i] - dt * 0.42 * speed);
        }
      }
    }

    // Push rolling frequency snapshot for 3D Terrain Visualizer
    if (state.settings.mode === 'terrain3d') {
      if (!state._terrainTimer) state._terrainTimer = 0;
      state._terrainTimer += dt * speed;
      if (state._terrainTimer >= 0.032) {
        state._terrainTimer = 0;
        const row = new Float32Array(48);
        for (let i = 0; i < 48; i++) {
          row[i] = state.smoothFreq[Math.floor((i / 48) * 200)];
        }
        state.terrainHistory.unshift(row);
        if (state.terrainHistory.length > 34) state.terrainHistory.pop();
      }
    }

    // Update live HUD level meters
    const bPct = clamp(Math.round(e.bass * 100), 0, 99);
    const mPct = clamp(Math.round(e.mid * 100), 0, 99);
    const tPct = clamp(Math.round(e.treble * 100), 0, 99);
    const aPct = clamp(Math.round(e.amp * 100), 0, 99);
    el.meterBass.style.transform = `scaleX(${bPct / 100})`;
    el.meterMid.style.transform = `scaleX(${mPct / 100})`;
    el.meterTreble.style.transform = `scaleX(${tPct / 100})`;
    el.meterAmp.style.transform = `scaleX(${aPct / 100})`;
    el.valBass.textContent = String(bPct).padStart(2, '0');
    el.valMid.textContent = String(mPct).padStart(2, '0');
    el.valTreble.textContent = String(tPct).padStart(2, '0');
    el.valAmp.textContent = String(aPct).padStart(2, '0');
  }

  /* --------------------------------------------------------------------------
   * 13. Color Utilities
   * ------------------------------------------------------------------------ */

  function getActivePalette() {
    const theme = COLOR_THEMES[state.settings.theme] || COLOR_THEMES.spectrum;
    if (!theme.cycle) return theme.colors;

    const shift = (state.animTime * 42) % 360;
    return [
      `hsl(${(shift) % 360}, 95%, 58%)`,
      `hsl(${(shift + 65) % 360}, 92%, 60%)`,
      `hsl(${(shift + 145) % 360}, 92%, 62%)`,
      `hsl(${(shift + 225) % 360}, 95%, 60%)`,
    ];
  }

  function buildHorizontalGradient(x0, y0, x1, y1, palette, alpha = 1) {
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
    const stops = [0, 0.34, 0.68, 1];
    palette.forEach((color, idx) => {
      grad.addColorStop(stops[idx], alpha < 1 ? withAlpha(color, alpha) : color);
    });
    return grad;
  }

  function withAlpha(color, alpha) {
    if (color.startsWith('hsl(')) {
      return color.replace('hsl(', 'hsla(').replace(')', `, ${alpha})`);
    }
    const hex = color.replace('#', '');
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  /* --------------------------------------------------------------------------
   * 14. Background Environments (5 Reactive Modes)
   * ------------------------------------------------------------------------ */

  function initVisualPools() {
    // Particles pool (Mode 6)
    state.particles = Array.from({ length: 140 }, (_, i) => {
      const angle = Math.random() * Math.PI * 2;
      const dist = 0.08 + Math.random() * 0.44;
      return {
        x: 0.5 + Math.cos(angle) * dist,
        y: 0.5 + Math.sin(angle) * dist,
        vx: (Math.random() - 0.5) * 0.0018,
        vy: (Math.random() - 0.5) * 0.0018,
        size: 1.5 + Math.random() * 2.8,
        band: i % 128,
        colorIdx: i % 4,
      };
    });

    // Parallax starfield pool
    state.stars = Array.from({ length: 150 }, () => ({
      x: (Math.random() - 0.5) * 2,
      y: (Math.random() - 0.5) * 2,
      z: Math.random() * 1.5 + 0.1,
    }));

    // Seed terrain history buffer so 3D view renders immediately on switch
    state.terrainHistory = Array.from({ length: 34 }, () => new Float32Array(48));
  }

  function drawBackground(palette, dt) {
    const { width: w, height: h } = state;
    const bass = state.energy.bass;
    const mid = state.energy.mid;
    const bg = state.settings.bg;

    if (bg === 'charcoal') {
      ctx.fillStyle = '#0d0f15';
      ctx.fillRect(0, 0, w, h);
      return;
    }

    // Obsidian base gradient
    const base = ctx.createRadialGradient(w * 0.5, h * 0.48, Math.min(w, h) * 0.05, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    base.addColorStop(0, '#0f1324');
    base.addColorStop(0.55, '#070911');
    base.addColorStop(1, '#04050a');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);

    if (bg === 'nebula') {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const glowA = ctx.createRadialGradient(
        w * (0.28 + Math.sin(state.animTime * 0.4) * 0.08),
        h * (0.35 + Math.cos(state.animTime * 0.3) * 0.07),
        0,
        w * 0.3,
        h * 0.4,
        Math.max(w, h) * (0.42 + bass * 0.16)
      );
      glowA.addColorStop(0, withAlpha(palette[0], 0.18 + bass * 0.16));
      glowA.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glowA;
      ctx.fillRect(0, 0, w, h);

      const glowB = ctx.createRadialGradient(
        w * (0.72 + Math.cos(state.animTime * 0.35) * 0.09),
        h * (0.62 + Math.sin(state.animTime * 0.25) * 0.08),
        0,
        w * 0.7,
        h * 0.6,
        Math.max(w, h) * (0.4 + mid * 0.14)
      );
      glowB.addColorStop(0, withAlpha(palette[3], 0.16 + mid * 0.15));
      glowB.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glowB;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    } else if (bg === 'grid') {
      const horizonY = h * 0.56;
      ctx.save();
      ctx.strokeStyle = withAlpha(palette[0], 0.14 + bass * 0.16);
      ctx.lineWidth = 1;

      // Converging vertical perspective lines
      const cols = 16;
      for (let i = -cols; i <= cols; i++) {
        ctx.beginPath();
        ctx.moveTo(w * 0.5 + i * 24, horizonY);
        ctx.lineTo(w * 0.5 + i * 160, h);
        ctx.stroke();
      }

      // Scrolling horizontal depth lines
      const scroll = (state.animTime * (0.6 + bass * 0.8) * state.settings.speed) % 1;
      for (let r = 0; r < 12; r++) {
        const p = (r + scroll) / 12;
        const y = horizonY + Math.pow(p, 2.2) * (h - horizonY);
        ctx.globalAlpha = 0.08 + p * (0.34 + bass * 0.25);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.restore();
    } else if (bg === 'stars') {
      const cx = w * 0.5;
      const cy = h * 0.5;
      const starSpeed = (0.28 + bass * 1.65) * state.settings.speed;
      ctx.save();
      state.stars.forEach((s, i) => {
        s.z -= dt * starSpeed * 0.5;
        if (s.z <= 0.06) {
          s.x = (Math.random() - 0.5) * 2;
          s.y = (Math.random() - 0.5) * 2;
          s.z = 1.6;
        }
        const sx = cx + (s.x / s.z) * w * 0.48;
        const sy = cy + (s.y / s.z) * h * 0.48;
        const size = clamp((1.7 - s.z) * (1.2 + bass * 1.2), 0.7, 3.6);
        ctx.fillStyle = withAlpha(palette[i % 4], clamp(1.1 - s.z * 0.65, 0.12, 0.9));
        ctx.beginPath();
        ctx.arc(sx, sy, size, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
    } else {
      // Subtle ambient radial halo for default Obsidian backdrop
      const halo = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.min(w, h) * 0.58);
      halo.addColorStop(0, withAlpha(palette[2], 0.08 + bass * 0.11));
      halo.addColorStop(0.55, withAlpha(palette[0], 0.03 + mid * 0.05));
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, w, h);
    }
  }

  /* --------------------------------------------------------------------------
   * 15. Eight Unique Canvas Audio Visualizers
   * ------------------------------------------------------------------------ */

  // 1. Equalizer Bars (with segmented neon glow, falling peak caps & floor reflection)
  function renderEqualizerBars(palette) {
    const { width: w, height: h } = state;
    const barCount = w < 560 ? 40 : w < 960 ? 58 : 80;
    const sidePad = Math.max(18, w * 0.06);
    const usableW = w - sidePad * 2;
    const gap = Math.max(2, usableW / barCount * 0.24);
    const barW = Math.max(2, (usableW - gap * (barCount - 1)) / barCount);
    const baseY = h * 0.72;
    const maxH = h * 0.48;

    const grad = buildHorizontalGradient(sidePad, 0, w - sidePad, 0, palette);
    const reflectGrad = ctx.createLinearGradient(0, baseY, 0, baseY + maxH * 0.36);
    reflectGrad.addColorStop(0, withAlpha(palette[0], 0.24));
    reflectGrad.addColorStop(1, 'rgba(0,0,0,0)');

    ctx.save();
    // Baseline glow line
    ctx.strokeStyle = buildHorizontalGradient(sidePad, baseY, w - sidePad, baseY, palette, 0.45);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sidePad, baseY + 0.5);
    ctx.lineTo(w - sidePad, baseY + 0.5);
    ctx.stroke();

    for (let i = 0; i < barCount; i++) {
      const binIdx = Math.floor((i / barCount) * 192);
      const val = clamp(state.smoothFreq[binIdx], 0, 1.08);
      const barH = Math.max(3, val * maxH);
      const x = sidePad + i * (barW + gap);
      const y = baseY - barH;

      // Primary glowing bar
      ctx.fillStyle = grad;
      ctx.shadowColor = palette[Math.floor((i / barCount) * 3.99)];
      ctx.shadowBlur = 12 + state.energy.bass * 12;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, [Math.min(4, barW / 2), Math.min(4, barW / 2), 0, 0]);
      ctx.fill();

      // Subtle glass reflection underneath baseline
      ctx.shadowBlur = 0;
      ctx.fillStyle = reflectGrad;
      ctx.fillRect(x, baseY + 3, barW, barH * 0.32);

      // Falling peak cap indicator
      const capVal = clamp(state.peakCaps[Math.min(127, Math.floor((i / barCount) * 127))], 0, 1.08);
      const capY = baseY - Math.max(6, capVal * maxH) - 4;
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(x, capY, barW, 2.5);
    }
    ctx.restore();
  }

  // 2. Circular Spectrum (360° radiating bars + pulsing neon core + shockwaves)
  function renderCircularSpectrum(palette, dt) {
    const { width: w, height: h } = state;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const bass = state.energy.bass;
    const baseRadius = minDim * (0.175 + bass * 0.04);
    const barCount = 120;
    const maxLen = minDim * 0.27;
    const rotation = state.animTime * 0.22 * state.settings.speed;

    ctx.save();

    // Expanding beat shockwave rings
    state.shockwaves = state.shockwaves.filter((sw) => {
      sw.radius += dt * (0.45 + bass * 0.45);
      sw.alpha -= dt * 1.1;
      if (sw.alpha <= 0) return false;
      ctx.strokeStyle = withAlpha(palette[0], sw.alpha * 0.55);
      ctx.lineWidth = sw.weight;
      ctx.beginPath();
      ctx.arc(cx, cy, sw.radius * minDim, 0, Math.PI * 2);
      ctx.stroke();
      return true;
    });

    // Core inner glow
    const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, baseRadius * 1.45);
    coreGrad.addColorStop(0, withAlpha(palette[0], 0.22 + bass * 0.28));
    coreGrad.addColorStop(0.55, withAlpha(palette[2], 0.14 + bass * 0.14));
    coreGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, baseRadius * 1.45, 0, Math.PI * 2);
    ctx.fill();

    // Rotating subtle outer orbital arc
    ctx.strokeStyle = withAlpha(palette[3], 0.35 + state.energy.mid * 0.35);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, baseRadius * 0.88, rotation, rotation + Math.PI * 1.4);
    ctx.stroke();

    // 360-degree symmetrical frequency bars
    for (let i = 0; i < barCount; i++) {
      const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2 + rotation * 0.25;
      // Mirror spectrum around left/right halves for balanced geometry
      const mirrored = i < barCount / 2 ? i : barCount - i;
      const val = clamp(state.smoothFreq[Math.floor((mirrored / (barCount / 2)) * 185)], 0, 1.1);
      const len = 6 + val * maxLen;

      const x0 = cx + Math.cos(angle) * baseRadius;
      const y0 = cy + Math.sin(angle) * baseRadius;
      const x1 = cx + Math.cos(angle) * (baseRadius + len);
      const y1 = cy + Math.sin(angle) * (baseRadius + len);

      const cIdx = Math.floor((mirrored / (barCount / 2)) * 3.99);
      ctx.strokeStyle = palette[cIdx];
      ctx.shadowColor = palette[cIdx];
      ctx.shadowBlur = 10;
      ctx.lineWidth = Math.max(2, (minDim / 260) * 1.8);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // Crisp central ring outline
    ctx.shadowColor = palette[0];
    ctx.shadowBlur = 18;
    ctx.strokeStyle = buildHorizontalGradient(cx - baseRadius, cy, cx + baseRadius, cy, palette);
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, baseRadius - 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Audio Waveform (Multi-layered chromatic oscilloscope ribbons)
  function renderAudioWaveform(palette) {
    const { width: w, height: h } = state;
    const midY = h * 0.5;
    const ampScale = h * 0.34 * state.settings.sensitivity * (0.75 + state.settings.bassBoost * 0.25);

    ctx.save();
    // Subtle center oscilloscope axis
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const layers = [
      { color: palette[3], offset: -18, width: 1.5, alpha: 0.45, scale: 0.72 },
      { color: palette[2], offset: 14, width: 2, alpha: 0.65, scale: 0.88 },
      { color: palette[0], offset: 0, width: 3, alpha: 1, scale: 1.0 },
    ];

    const step = Math.max(2, Math.floor(state.timeData.length / 180));
    layers.forEach((layer) => {
      ctx.strokeStyle = withAlpha(layer.color, layer.alpha);
      ctx.shadowColor = layer.color;
      ctx.shadowBlur = layer.width > 2 ? 18 : 8;
      ctx.lineWidth = layer.width;
      ctx.lineJoin = 'round';
      ctx.beginPath();

      let prevX = 0;
      let prevY = midY;
      for (let i = 0; i < state.timeData.length; i += step) {
        const t = i / (state.timeData.length - 1);
        const x = t * w;
        const sample = (state.timeData[i] - 128) / 128;
        // Soft edge windowing so ends anchor neatly
        const windowEnv = Math.sin(t * Math.PI);
        const y = midY + (sample * ampScale * layer.scale * (0.28 + 0.72 * windowEnv)) + layer.offset * windowEnv;

        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          const mx = (prevX + x) * 0.5;
          const my = (prevY + y) * 0.5;
          ctx.quadraticCurveTo(prevX, prevY, mx, my);
        }
        prevX = x;
        prevY = y;
      }
      ctx.lineTo(w, midY);
      ctx.stroke();
    });
    ctx.restore();
  }

  // 4. Mirrored Spectrum (Symmetrical dual horizon spectrum bars)
  function renderMirroredSpectrum(palette) {
    const { width: w, height: h } = state;
    const midY = h * 0.5;
    const sidePad = Math.max(16, w * 0.05);
    const usableW = w - sidePad * 2;
    const halfBars = w < 560 ? 28 : 48;
    const totalBars = halfBars * 2;
    const gap = Math.max(2, (usableW / totalBars) * 0.25);
    const barW = Math.max(2, (usableW - gap * (totalBars - 1)) / totalBars);
    const maxH = h * 0.36;

    const gradTop = ctx.createLinearGradient(0, midY - maxH, 0, midY);
    gradTop.addColorStop(0, palette[3]);
    gradTop.addColorStop(0.5, palette[2]);
    gradTop.addColorStop(1, palette[0]);

    const gradBot = ctx.createLinearGradient(0, midY, 0, midY + maxH);
    gradBot.addColorStop(0, palette[0]);
    gradBot.addColorStop(0.55, palette[1]);
    gradBot.addColorStop(1, withAlpha(palette[3], 0.35));

    ctx.save();
    // Horizon glowing filament
    ctx.strokeStyle = buildHorizontalGradient(sidePad, midY, w - sidePad, midY, palette, 0.7);
    ctx.shadowColor = palette[0];
    ctx.shadowBlur = 12;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(sidePad, midY);
    ctx.lineTo(w - sidePad, midY);
    ctx.stroke();

    const cx = w * 0.5;
    for (let i = 0; i < halfBars; i++) {
      const val = clamp(state.smoothFreq[Math.floor((i / halfBars) * 185)], 0, 1.08);
      const bh = Math.max(3, val * maxH);
      const offset = i * (barW + gap) + gap * 0.5;

      const xRight = cx + offset;
      const xLeft = cx - offset - barW;

      ctx.shadowColor = palette[Math.floor((i / halfBars) * 3.99)];
      ctx.shadowBlur = 10;

      // Upper spectrum
      ctx.fillStyle = gradTop;
      ctx.beginPath();
      ctx.roundRect(xRight, midY - bh - 2, barW, bh, [barW / 2, barW / 2, 0, 0]);
      ctx.roundRect(xLeft, midY - bh - 2, barW, bh, [barW / 2, barW / 2, 0, 0]);
      ctx.fill();

      // Lower mirrored spectrum
      ctx.fillStyle = gradBot;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.roundRect(xRight, midY + 2, barW, bh, [0, 0, barW / 2, barW / 2]);
      ctx.roundRect(xLeft, midY + 2, barW, bh, [0, 0, barW / 2, barW / 2]);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  // 5. Radial Waveform (3 phase-shifted harmonic closed polar loops)
  function renderRadialWaveform(palette) {
    const { width: w, height: h } = state;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const baseR = Math.min(w, h) * 0.23;
    const pts = 160;
    const rot = state.animTime * 0.32 * state.settings.speed;

    ctx.save();
    for (let shell = 2; shell >= 0; shell--) {
      const color = palette[(shell + 1) % 4];
      const shellScale = 1 + shell * 0.16 + state.energy.bass * 0.08;
      const phase = shell * 1.15;

      ctx.strokeStyle = withAlpha(color, shell === 0 ? 0.98 : 0.42 + (2 - shell) * 0.15);
      ctx.shadowColor = color;
      ctx.shadowBlur = shell === 0 ? 22 : 10;
      ctx.lineWidth = shell === 0 ? 3 : 1.75;
      ctx.beginPath();

      for (let i = 0; i <= pts; i++) {
        const idx = i % pts;
        const angle = (idx / pts) * Math.PI * 2 + rot * (shell % 2 === 0 ? 1 : -0.7);
        const tdIdx = Math.floor((idx / pts) * state.timeData.length);
        const wave = ((state.timeData[tdIdx] - 128) / 128) * state.settings.sensitivity;
        const freqLift = state.smoothFreq[Math.floor((idx / pts) * 160)] * 0.38;
        const r =
          baseR * shellScale +
          wave * baseR * 0.46 * (0.7 + state.settings.bassBoost * 0.25) +
          freqLift * baseR * 0.45 +
          Math.sin(angle * 3 + phase + state.animTime * 2) * (6 + state.energy.mid * 10);

        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();

      if (shell === 0) {
        const fillGrad = ctx.createRadialGradient(cx, cy, baseR * 0.15, cx, cy, baseR * 1.35);
        fillGrad.addColorStop(0, withAlpha(palette[0], 0.16 + state.energy.bass * 0.18));
        fillGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = fillGrad;
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // 6. Particle Visualizer (Reactive orbital constellation with bass bursts & trails)
  function renderParticles(palette, dt) {
    const { width: w, height: h } = state;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const bass = state.energy.bass;
    const speedMult = state.settings.speed * (0.85 + bass * 2.2);
    const linkDist = Math.min(w, h) * 0.15;

    const coords = [];
    ctx.save();

    for (let i = 0; i < state.particles.length; i++) {
      const p = state.particles[i];
      const f = state.smoothFreq[p.band] || 0;

      // Orbit + radial impulse on bass hit
      const dx = p.x - 0.5;
      const dy = p.y - 0.5;
      const dist = Math.hypot(dx, dy) || 0.001;
      const nx = dx / dist;
      const ny = dy / dist;

      // Tangential swirl force
      p.vx += (-ny * 0.00018 + p.vx * 0.0) * dt * 60;
      p.vy += (nx * 0.00018) * dt * 60;

      // Radial beat push + gentle pull back toward arena center
      if (state.energy.bassImpulse > 0.06) {
        p.vx += nx * state.energy.bassImpulse * 0.012;
        p.vy += ny * state.energy.bassImpulse * 0.012;
      }
      if (dist > 0.44) {
        p.vx -= nx * 0.00055;
        p.vy -= ny * 0.00055;
      }

      p.vx *= 0.96;
      p.vy *= 0.96;
      p.x += p.vx * speedMult;
      p.y += p.vy * speedMult;

      // Wrap bounds safely
      if (p.x < 0.02 || p.x > 0.98) p.vx *= -1;
      if (p.y < 0.02 || p.y > 0.98) p.vy *= -1;
      p.x = clamp(p.x, 0.02, 0.98);
      p.y = clamp(p.y, 0.02, 0.98);

      const px = p.x * w;
      const py = p.y * h;
      const r = p.size * (0.85 + f * 2.2 + bass * 0.6);
      coords.push({ x: px, y: py, r, c: palette[p.colorIdx] });
    }

    // Draw proximity constellation lines
    ctx.lineWidth = 1;
    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j += 2) {
        const dx = coords[i].x - coords[j].x;
        const dy = coords[i].y - coords[j].y;
        const d = Math.hypot(dx, dy);
        if (d < linkDist) {
          const alpha = (1 - d / linkDist) * (0.28 + bass * 0.25);
          ctx.strokeStyle = withAlpha(coords[i].c, alpha);
          ctx.beginPath();
          ctx.moveTo(coords[i].x, coords[i].y);
          ctx.lineTo(coords[j].x, coords[j].y);
          ctx.stroke();
        }
      }
    }

    // Draw glowing neon particles
    coords.forEach((pt) => {
      ctx.fillStyle = pt.c;
      ctx.shadowColor = pt.c;
      ctx.shadowBlur = 12 + bass * 10;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
      ctx.fill();
    });

    // Subtle central bass reactor halo
    const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.min(w, h) * (0.14 + bass * 0.1));
    core.addColorStop(0, withAlpha(palette[0], 0.24 + bass * 0.22));
    core.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.shadowBlur = 0;
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.min(w, h) * (0.14 + bass * 0.1), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 7. Neon Frequency Spectrum (Smooth logarithmic filled mountain curve + Hz ticks)
  function renderNeonFrequencySpectrum(palette) {
    const { width: w, height: h } = state;
    const padX = Math.max(20, w * 0.05);
    const usableW = w - padX * 2;
    const baseY = h * 0.78;
    const maxH = h * 0.54;
    const points = 96;

    const coords = [];
    for (let i = 0; i < points; i++) {
      const t = i / (points - 1);
      const val = clamp(state.smoothFreq[Math.floor(t * 215)], 0, 1.1);
      coords.push({ x: padX + t * usableW, y: baseY - val * maxH });
    }

    ctx.save();
    // Subtle vertical frequency grid ticks
    const labels = ['60 Hz', '250 Hz', '1 kHz', '4 kHz', '12 kHz'];
    ctx.font = `500 11px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    labels.forEach((lbl, idx) => {
      const t = idx / (labels.length - 1);
      const x = padX + t * usableW;
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, h * 0.18);
      ctx.lineTo(x, baseY);
      ctx.stroke();

      ctx.fillStyle = 'rgba(165, 174, 199, 0.7)';
      ctx.fillText(lbl, x, baseY + 20);
    });

    // Filled gradient area under curve
    const areaGrad = ctx.createLinearGradient(0, baseY - maxH, 0, baseY);
    areaGrad.addColorStop(0, withAlpha(palette[3], 0.45));
    areaGrad.addColorStop(0.45, withAlpha(palette[2], 0.25));
    areaGrad.addColorStop(1, withAlpha(palette[0], 0.02));

    ctx.beginPath();
    ctx.moveTo(padX, baseY);
    ctx.lineTo(coords[0].x, coords[0].y);
    for (let i = 1; i < coords.length - 1; i++) {
      const mx = (coords[i].x + coords[i + 1].x) * 0.5;
      const my = (coords[i].y + coords[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(coords[i].x, coords[i].y, mx, my);
    }
    ctx.lineTo(coords[coords.length - 1].x, coords[coords.length - 1].y);
    ctx.lineTo(w - padX, baseY);
    ctx.closePath();
    ctx.fillStyle = areaGrad;
    ctx.fill();

    // Glowing neon top stroke
    ctx.beginPath();
    ctx.moveTo(coords[0].x, coords[0].y);
    for (let i = 1; i < coords.length - 1; i++) {
      const mx = (coords[i].x + coords[i + 1].x) * 0.5;
      const my = (coords[i].y + coords[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(coords[i].x, coords[i].y, mx, my);
    }
    ctx.lineTo(coords[coords.length - 1].x, coords[coords.length - 1].y);
    ctx.strokeStyle = buildHorizontalGradient(padX, 0, w - padX, 0, palette);
    ctx.shadowColor = palette[0];
    ctx.shadowBlur = 18 + state.energy.bass * 12;
    ctx.lineWidth = 3.2;
    ctx.stroke();

    // Baseline
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, baseY);
    ctx.lineTo(w - padX, baseY);
    ctx.stroke();
    ctx.restore();
  }

  // 8. 3D-Style Audio Visualizer (Perspective wireframe audio terrain ribbons)
  function renderTerrain3D(palette) {
    const { width: w, height: h } = state;
    const rows = state.terrainHistory.length;
    if (rows === 0) return;

    const cols = state.terrainHistory[0].length;
    const horizonY = h * 0.28;
    const baseY = h * 0.9;
    const centerX = w * 0.5;
    const bass = state.energy.bass;

    // Subtle synth sun behind mountain horizon
    ctx.save();
    const sunR = Math.min(w, h) * (0.14 + bass * 0.025);
    const sunY = horizonY + sunR * 0.35;
    const sunGrad = ctx.createLinearGradient(centerX, sunY - sunR, centerX, sunY + sunR);
    sunGrad.addColorStop(0, withAlpha(palette[3], 0.55));
    sunGrad.addColorStop(0.55, withAlpha(palette[2], 0.28));
    sunGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(centerX, sunY, sunR, 0, Math.PI * 2);
    ctx.fill();

    // Render from far row to near row (painter's algorithm)
    for (let r = rows - 1; r >= 0; r--) {
      const depth = r / (rows - 1); // 0 = nearest, 1 = farthest
      const perspective = 1 / (1 + depth * 2.55);
      const yBase = horizonY + (baseY - horizonY) * perspective;
      const rowWidth = w * (0.28 + perspective * 0.86);
      const elevScale = Math.min(w, h) * 0.22 * perspective * (0.85 + state.settings.bassBoost * 0.25);

      const row = state.terrainHistory[r];
      const strokeColor = withAlpha(
        palette[Math.floor((1 - depth) * 3.99)],
        0.16 + (1 - depth) * 0.82
      );

      ctx.beginPath();
      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1) - 0.5; // -0.5 .. +0.5
        // Symmetrical mountain ridges with subtle dip in the center valley
        const distCenter = Math.abs(u) * 2;
        const sampleIdx = Math.floor(distCenter * (cols - 1));
        const val = row[sampleIdx] || 0;
        const valleyWeight = 0.45 + 0.55 * Math.sin(distCenter * Math.PI);
        const x = centerX + u * rowWidth;
        const y = yBase - val * elevScale * valleyWeight;
        if (c === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      // Darken behind foreground ribbons to sell real 3D occlusion
      ctx.save();
      ctx.lineTo(centerX + rowWidth * 0.5, h);
      ctx.lineTo(centerX - rowWidth * 0.5, h);
      ctx.closePath();
      ctx.fillStyle = `rgba(6, 7, 13, ${0.42 + (1 - depth) * 0.42})`;
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = strokeColor;
      ctx.shadowColor = palette[r % 4];
      ctx.shadowBlur = r < 6 ? 12 : 0;
      ctx.lineWidth = 1.1 + (1 - depth) * 1.4;
      ctx.stroke();
    }
    ctx.restore();
  }

  /* --------------------------------------------------------------------------
   * 16. Main Animation Loop & Responsive Canvas Scaling
   * ------------------------------------------------------------------------ */

  function resizeCanvas() {
    const rect = el.stage.getBoundingClientRect();
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.width = Math.max(1, Math.floor(rect.width));
    state.height = Math.max(1, Math.floor(rect.height));

    el.canvas.width = Math.floor(state.width * state.dpr);
    el.canvas.height = Math.floor(state.height * state.dpr);
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  }

  function syncPlayerProgress() {
    if (state.isSeeking) return;

    if (state.source === 'youtube' && state.ytPlayer && state.ytReady) {
      try {
        const cur = state.ytPlayer.getCurrentTime?.() || 0;
        const dur = state.ytPlayer.getDuration?.() || state.ytDuration || 0;
        if (dur > 0) {
          el.currentTime.textContent = formatTime(cur);
          el.totalDuration.textContent = formatTime(dur);
          el.seekSlider.max = String(dur);
          el.seekSlider.value = String(cur);
        }
      } catch {
        // Ignore timing errors while player reloads
      }
      return;
    }

    if (state.isDemoActive) {
      el.currentTime.textContent = 'LIVE';
      el.totalDuration.textContent = 'SYNTH';
      return;
    }

    const dur = el.audio.duration;
    const cur = el.audio.currentTime;
    if (Number.isFinite(dur) && dur > 0) {
      el.currentTime.textContent = formatTime(cur);
      el.totalDuration.textContent = formatTime(dur);
      el.seekSlider.max = String(dur);
      el.seekSlider.value = String(cur);
    }
  }

  function renderFrame(now) {
    const dt = clamp((now - state.lastFrameTime) / 1000, 0.001, 0.05);
    state.lastFrameTime = now;
    state.animTime += dt * (state.isPlaying ? 1 : 0.35);

    updateAudioAnalysis(dt);
    const palette = getActivePalette();

    drawBackground(palette, dt);

    switch (state.settings.mode) {
      case 'bars':
        renderEqualizerBars(palette);
        break;
      case 'circular':
        renderCircularSpectrum(palette, dt);
        break;
      case 'waveform':
        renderAudioWaveform(palette);
        break;
      case 'mirrored':
        renderMirroredSpectrum(palette);
        break;
      case 'radial':
        renderRadialWaveform(palette);
        break;
      case 'particles':
        renderParticles(palette, dt);
        break;
      case 'neon':
        renderNeonFrequencySpectrum(palette);
        break;
      case 'terrain3d':
        renderTerrain3D(palette);
        break;
      default:
        renderEqualizerBars(palette);
    }

    syncPlayerProgress();
    state.rafId = requestAnimationFrame(renderFrame);
  }

  /* --------------------------------------------------------------------------
   * 17. Event Listeners & Keyboard / Touch Shortcuts
   * ------------------------------------------------------------------------ */

  function bindEvents() {
    window.addEventListener('resize', () => {
      resizeCanvas();
      if (window.innerWidth > 1080 && state.panelOpen) {
        el.app.dataset.panel = 'open';
      }
    });

    // Source switch buttons
    el.sourceLocalBtn.addEventListener('click', () => setSourceMode('local', false));
    el.sourceYoutubeBtn.addEventListener('click', () => setSourceMode('youtube', true));

    // Header actions
    el.toggleControlsBtn.addEventListener('click', () => setControlsHidden(!state.controlsHidden));
    el.restoreUiBtn.addEventListener('click', () => setControlsHidden(false));
    el.togglePanelBtn.addEventListener('click', () => setPanelOpen(!state.panelOpen));
    el.panelBackdrop.addEventListener('click', () => setPanelOpen(false));
    el.fullscreenBtn.addEventListener('click', enterFullscreenStudio);
    el.exitFullscreenBtn.addEventListener('click', exitFullscreenStudio);

    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement) {
        el.app.classList.remove('is-fullscreen', 'fs-idle');
        clearTimeout(state.fsIdleTimer);
        setTimeout(resizeCanvas, 80);
      }
    });

    ['mousemove', 'touchstart', 'pointerdown'].forEach((evt) => {
      el.stage.addEventListener(evt, bumpFullscreenActivity, { passive: true });
    });

    // Fullscreen studio controls
    el.fsPrevModeBtn.addEventListener('click', () => cycleVisualizerMode(-1));
    el.fsNextModeBtn.addEventListener('click', () => cycleVisualizerMode(1));
    el.fsPlayPauseBtn.addEventListener('click', togglePlayPause);

    // Panel Tabs
    el.tabVisualizer.addEventListener('click', () => activatePanelTab('visualizer'));
    el.tabLibrary.addEventListener('click', () => activatePanelTab('library'));

    // Visualizer Mode Grid
    el.modeGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('.mode-card');
      if (btn) setVisualizerMode(btn.dataset.mode);
    });

    // Color Themes
    el.paletteGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('.palette-btn');
      if (btn) setColorTheme(btn.dataset.theme);
    });

    // Background selector
    el.bgSelector.addEventListener('click', (e) => {
      const btn = e.target.closest('.bg-btn');
      if (btn) setBackgroundMode(btn.dataset.bg);
    });

    // Sliders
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

    el.resetSettingsBtn.addEventListener('click', resetAllSettings);

    // File uploads
    const triggerUpload = () => el.audioFileInput.click();
    el.heroUploadBtn.addEventListener('click', triggerUpload);
    el.uploadFilesBtn.addEventListener('click', triggerUpload);
    el.audioFileInput.addEventListener('change', (e) => {
      addLocalFiles(e.target.files);
      e.target.value = ''; // Allow re-selecting the same file later
    });

    // Demo Beat buttons
    el.heroDemoBtn.addEventListener('click', startDemoBeat);
    el.panelDemoBtn.addEventListener('click', startDemoBeat);

    // Drag & Drop audio files onto stage
    el.stage.addEventListener('dragenter', (e) => {
      e.preventDefault();
      state.dragDepth++;
      el.dropOverlay.classList.add('is-active');
    });
    el.stage.addEventListener('dragover', (e) => e.preventDefault());
    el.stage.addEventListener('dragleave', () => {
      state.dragDepth = Math.max(0, state.dragDepth - 1);
      if (state.dragDepth === 0) el.dropOverlay.classList.remove('is-active');
    });
    el.stage.addEventListener('drop', (e) => {
      e.preventDefault();
      state.dragDepth = 0;
      el.dropOverlay.classList.remove('is-active');
      if (e.dataTransfer?.files?.length) {
        addLocalFiles(e.dataTransfer.files);
      }
    });

    // YouTube Form & Dock
    el.youtubeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      loadYouTubeVideo(el.youtubeUrlInput.value);
    });
    el.ytDockCollapseBtn.addEventListener('click', () => {
      el.ytDock.classList.toggle('is-collapsed');
    });

    // Playlist Clear
    el.clearPlaylistBtn.addEventListener('click', clearPlaylist);

    // Player transport controls
    el.playPauseBtn.addEventListener('click', togglePlayPause);
    el.nextBtn.addEventListener('click', playNextTrack);
    el.prevBtn.addEventListener('click', playPrevTrack);
    el.quickCycleModeBtn.addEventListener('click', () => {
      cycleVisualizerMode(1);
      showToast(`Mode: ${VISUALIZER_MODES.find((m) => m.id === state.settings.mode)?.label}`);
    });

    el.shuffleBtn.addEventListener('click', () => {
      state.shuffle = !state.shuffle;
      el.shuffleBtn.setAttribute('aria-pressed', String(state.shuffle));
      showToast(`Shuffle ${state.shuffle ? 'enabled' : 'disabled'}`);
    });

    el.repeatBtn.addEventListener('click', () => {
      const order = ['off', 'all', 'one'];
      state.repeatMode = order[(order.indexOf(state.repeatMode) + 1) % order.length];
      el.repeatBtn.setAttribute('aria-pressed', String(state.repeatMode !== 'off'));
      el.repeatBtn.setAttribute('aria-label', `Repeat mode: ${state.repeatMode}`);
      el.repeatOneBadge.classList.toggle('hidden', state.repeatMode !== 'one');
      showToast(`Repeat: ${state.repeatMode}`);
    });

    // Seek bar (mouse + touch friendly)
    const startSeek = () => {
      state.isSeeking = true;
    };
    const commitSeek = () => {
      const target = parseFloat(el.seekSlider.value);
      if (state.source === 'youtube' && state.ytPlayer && state.ytReady) {
        state.ytPlayer.seekTo(target, true);
      } else if (!state.isDemoActive && Number.isFinite(el.audio.duration)) {
        el.audio.currentTime = target;
      }
      state.isSeeking = false;
    };
    el.seekSlider.addEventListener('pointerdown', startSeek);
    el.seekSlider.addEventListener('input', () => {
      el.currentTime.textContent = formatTime(parseFloat(el.seekSlider.value));
    });
    el.seekSlider.addEventListener('change', commitSeek);
    el.seekSlider.addEventListener('pointerup', () => {
      state.isSeeking = false;
    });
    el.seekSlider.addEventListener('pointercancel', () => {
      state.isSeeking = false;
    });
    window.addEventListener('pointerup', () => {
      if (state.isSeeking) state.isSeeking = false;
    });

    // Volume & mute
    el.volumeSlider.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      state.settings.volume = val;
      if (val > 0) state.isMuted = false;
      saveSettings();
      applyVolumeToOutputs();
    });

    el.muteBtn.addEventListener('click', () => {
      if (state.isMuted) {
        state.isMuted = false;
        if (state.settings.volume === 0) state.settings.volume = state.previousVolume || 0.8;
      } else {
        state.previousVolume = state.settings.volume;
        state.isMuted = true;
      }
      applyVolumeToOutputs();
    });

    // HTML5 Audio element lifecycle events
    el.audio.addEventListener('play', () => {
      state.isPlaying = true;
      updatePlayIcons();
    });
    el.audio.addEventListener('pause', () => {
      if (!state.isDemoActive && state.source === 'local') {
        state.isPlaying = false;
        updatePlayIcons();
      }
    });
    el.audio.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(el.audio.duration)) {
        el.totalDuration.textContent = formatTime(el.audio.duration);
        el.seekSlider.max = String(el.audio.duration);
      }
    });
    el.audio.addEventListener('ended', () => {
      if (state.repeatMode === 'one') {
        el.audio.currentTime = 0;
        el.audio.play().catch(() => {});
      } else if (state.shuffle || state.currentIndex + 1 < state.playlist.length || state.repeatMode === 'all') {
        playNextTrack();
      } else {
        state.isPlaying = false;
        updatePlayIcons();
      }
    });
    el.audio.addEventListener('error', () => {
      if (el.audio.src) {
        showToast('Could not decode this audio file format.', true);
      }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      const tag = e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'f' || e.key === 'F') {
        if (el.app.classList.contains('is-fullscreen')) exitFullscreenStudio();
        else enterFullscreenStudio();
      } else if (e.key === 'Escape' && el.app.classList.contains('is-fullscreen')) {
        exitFullscreenStudio();
      } else if (e.key === 'h' || e.key === 'H') {
        setControlsHidden(!state.controlsHidden);
      } else if (e.key === 'm' || e.key === 'M') {
        el.muteBtn.click();
      } else if (e.key === 'ArrowRight' && state.source === 'local' && !state.isDemoActive && Number.isFinite(el.audio.duration)) {
        el.audio.currentTime = Math.min(el.audio.duration, el.audio.currentTime + 5);
      } else if (e.key === 'ArrowLeft' && state.source === 'local' && !state.isDemoActive) {
        el.audio.currentTime = Math.max(0, el.audio.currentTime - 5);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.settings.volume = clamp(state.settings.volume + 0.05, 0, 1);
        state.isMuted = false;
        saveSettings();
        applyVolumeToOutputs();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.settings.volume = clamp(state.settings.volume - 0.05, 0, 1);
        saveSettings();
        applyVolumeToOutputs();
      } else if (e.key >= '1' && e.key <= '8') {
        const mode = VISUALIZER_MODES[Number(e.key) - 1];
        if (mode) setVisualizerMode(mode.id);
      }
    });

    // Release object URLs cleanly before tab closes
    window.addEventListener('beforeunload', () => {
      if (state.rafId) cancelAnimationFrame(state.rafId);
      stopDemoBeat();
      state.playlist.forEach(revokeTrackURLs);
      if (state.audioCtx && state.audioCtx.state !== 'closed') {
        state.audioCtx.close().catch(() => {});
      }
    });
  }

  /* --------------------------------------------------------------------------
   * 18. Bootstrap
   * ------------------------------------------------------------------------ */

  function init() {
    initVisualPools();
    setPanelOpen(window.innerWidth > 1080);
    setVisualizerMode(state.settings.mode);
    setColorTheme(state.settings.theme);
    setBackgroundMode(state.settings.bg);
    syncTuningSliders();
    applyVolumeToOutputs();
    updateAnalysisBadge();
    renderPlaylist();
    resizeCanvas();
    bindEvents();

    state.lastFrameTime = performance.now();
    state.rafId = requestAnimationFrame(renderFrame);
  }

  init();
})();
