// Orquestra a UI: microfone, sinalização, sessão de voz, lista de participantes e palco.

import { getAuthState, logout as apiLogout } from './api.js';
import { AUDIO_CONSTRAINTS, HUB_URL, ICE_SERVERS } from './config.js';
import {
  fillDeviceSelect, isMissingDevice, onDeviceChange, saveDevice, savedDevice, withDevice,
} from './devices.js';
import { setupHoverCard } from './hovercard.js';
import { closeAllMenus, repositionMenu, setupMenus } from './menus.js';
import { MeshVoiceSession } from './mesh.js';
import { VideoPreview } from './preview-dialog.js';
import {
  bitrateFor, constraintsFor, fillBudgetSelect, fillQualitySelects, loadQuality, loadUploadBudget, normalizeQuality,
  perViewerBitrates, pickVideoCodec, qualityFromSelects, qualityLabel, saveQuality, saveUploadBudget, uploadEstimate,
} from './quality.js';
import { VoiceSignaling } from './signaling.js';
import { SpeakingDetector } from './speaking.js';
import { createStatsPanel } from './stats.js';
import { createChat } from './chat.js';
import { createServersUi } from './servers-ui.js';

const LOCAL_ID = 'local';
/** Chave do bloco da transmissão de uma pessoa no palco (os demais blocos usam o id do participante). */
const STREAM_PREFIX = 'stream:';
const streamKey = (id) => STREAM_PREFIX + id;
const isStreamKey = (key) => key?.startsWith(STREAM_PREFIX) ?? false;
const idOfStreamKey = (key) => key.slice(STREAM_PREFIX.length);
const KINDS = /** @type {const} */ (['camera', 'screen']);
/** Cantos possíveis da câmera sobre a tela: top/bottom + left/right. */
const CAM_CORNERS = ['tl', 'tr', 'bl', 'br'];
const TOAST_MS = 4000;

// Estado da conexão de cada peer. 'connected' não aparece (só o que precisa de atenção).
const STATE_LABELS = {
  waiting: 'conectando…',
  new: 'conectando…',
  connecting: 'conectando…',
  disconnected: 'instável',
  failed: 'falhou',
  closed: 'encerrado',
};

const VOICE_STATE_LABELS = {
  connecting: 'Conectando…',
  connected: 'Voz conectada',
  reconnecting: 'Reconectando…',
};

const STREAM_KINDS = {
  screen: { label: 'tela', title: 'Transmitindo tela', icon: '#i-screen' },
  camera: { label: 'câmera', title: 'Transmitindo câmera', icon: '#i-camera' },
};

const $ = (id) => document.getElementById(id);
const ui = {
  joinView: $('join-view'),
  menuLogout: $('menu-logout'),
  roomView: $('room-view'),
  callTimer: $('call-timer'),
  count: $('count'),
  list: $('participants'),
  muteBtn: $('mute-btn'),
  leaveBtn: $('leave-btn'),
  status: $('status'),
  log: $('log'),
  audioSink: $('remote-audio'),
  screenBtn: $('screen-btn'),
  cameraBtn: $('camera-btn'),
  stopStreamBtn: $('stop-stream-btn'),
  streamPanel: $('stream-panel'),
  streamPanelTitle: $('stream-panel-title'),
  streamPanelIcon: $('stream-panel-icon'),
  voiceState: $('voice-state'),
  roomAlert: $('room-alert'),
  roomAlertText: $('room-alert-text'),
  roomAlertClose: $('room-alert-close'),
  channelTitle: $('channel-title'),
  stageGrid: $('stage-grid'),
  stageStrip: $('stage-strip'),
  toast: $('toast'),
  selfAvatar: $('self-avatar'),
  selfName: $('self-name'),
  selfState: $('self-state'),
  main: document.querySelector('.main'),
  barMic: $('bar-mic'),
  barCamera: $('bar-camera'),
  barScreen: $('bar-screen'),
  barLeave: $('bar-leave'),
  pipBtn: $('pip-btn'),
  fullscreenBtn: $('fullscreen-btn'),
  streamTitle: $('stream-title'),
  streamTitleAvatar: $('stream-title-avatar'),
  streamTitleText: $('stream-title-text'),
  streamBadge: $('stream-badge'),
  streamQuality: $('stream-quality'),
  stageEmpty: $('stage-empty'),
  barCameraCaret: $('bar-camera-caret'),
  barScreenCaret: $('bar-screen-caret'),
  menuScreen: $('menu-screen'),
  menuCamera: $('menu-camera'),
  menuMore: $('menu-more'),
  menuScreenStop: $('menu-screen-stop'),
  menuScreenChange: $('menu-screen-change'),
  cameraSelect: $('camera-select'),
  cameraHint: $('camera-hint'),
  menuInvite: $('menu-invite'),
  optGrid: $('opt-grid'),
  optNonvideo: $('opt-nonvideo'),
  optStats: $('opt-stats'),
  chatToggle: $('chat-toggle'),
  chatUnread: $('chat-unread'),
  chatClose: $('chat-close'),
  chatTitle: $('chat-title'),
  joinCallBtn: $('join-call-btn'),
  optAutowatch: $('opt-autowatch'),
  optChatSound: $('opt-chat-sound'),
  stopWatchingBtn: $('stop-watching-btn'),
  streamPanelSub: $('stream-panel-sub'),
  menuMic: $('menu-mic'),
  micSelect: $('mic-select'),
  speakerField: $('speaker-field'),
  speakerSelect: $('speaker-select'),
  speakerHint: $('speaker-hint'),
  micLevel: $('mic-level'),
  outputVolume: $('output-volume'),
  outputVolumeValue: $('output-volume-value'),
  optDeafen: $('opt-deafen'),
  menuScreenSep: $('menu-screen-sep'),
  screenResolution: $('screen-resolution'),
  screenFps: $('screen-fps'),
  screenEstimate: $('screen-estimate'),
  optScreenPreview: $('opt-screen-preview'),
  cameraResolution: $('camera-resolution'),
  cameraFps: $('camera-fps'),
  cameraEstimate: $('camera-estimate'),
  optCameraPreview: $('opt-camera-preview'),
  streamCard: $('stream-card'),
  streamCardAvatar: $('stream-card-avatar'),
  streamCardName: $('stream-card-name'),
  streamCardVideo: $('stream-card-video'),
  streamCardWaiting: $('stream-card-waiting'),
  streamCardWatch: $('stream-card-watch'),
  streamCardWatchLabel: $('stream-card-watch-label'),
  streamCardSelf: $('stream-card-self'),
};

const LEVEL_SEGMENTS = 24;
/** O navegador deixa a página escolher a saída de áudio? (Chrome/Edge/Firefox sim; Safari: verificar) */
const canPickSpeaker = 'setSinkId' in HTMLMediaElement.prototype;

// Controles de qualidade dos menus ˅ da câmera e da tela.
const qualityControls = {
  camera: { resolution: ui.cameraResolution, fps: ui.cameraFps, estimate: ui.cameraEstimate, preview: ui.optCameraPreview, budget: $('camera-budget') },
  screen: { resolution: ui.screenResolution, fps: ui.screenFps, estimate: ui.screenEstimate, preview: ui.optScreenPreview, budget: $('screen-budget') },
};

// Botões que fazem a mesma coisa na doca (barra lateral) e na barra de controles do palco.
const muteButtons = [ui.muteBtn, ui.barMic];
const streamButtons = { camera: [ui.cameraBtn, ui.barCamera], screen: [ui.screenBtn, ui.barScreen] };

const signaling = new VoiceSignaling(HUB_URL);
/** Codec de vídeo preferido (H.264 se houver codificador por hardware); decidido uma vez. */
const videoCodecChoice = pickVideoCodec();
const preview = new VideoPreview({
  dialog: $('preview-dialog'),
  title: $('preview-title'),
  close: $('preview-close'),
  video: $('preview-video'),
  waiting: $('preview-waiting'),
  cameraField: $('preview-camera-field'),
  cameraSelect: $('preview-camera'),
  rechoose: $('preview-rechoose'),
  resolution: $('preview-resolution'),
  fps: $('preview-fps'),
  estimate: $('preview-estimate'),
  blocked: $('preview-blocked'),
  always: $('preview-always'),
  confirm: $('preview-confirm'),
  confirmLabel: $('preview-confirm-label'),
  budget: $('preview-budget'),
});
/** Cartão de prévia de quem transmite (criado no fim do módulo, depois do DOM pronto). */
let hoverCard = null;
const narrowScreen = window.matchMedia('(max-width: 720px)');

const state = {
  inRoom: false,
  /** Estado da voz exibido no painel. @type {'connecting' | 'connected' | 'reconnecting'} */
  voice: 'connecting',
  /** Canal de voz da chamada (id como texto, chave da sala no servidor) e nome dele. */
  room: '',
  channelName: '',
  /** Entrando num canal (botões de canal ficam desabilitados). */
  joining: false,
  /** Chat aberto no palco (os blocos viram miniaturas no topo). */
  chatMode: false,
  /**
   * Canal cujo chat está aberto, dentro ou fora da chamada (pode ser outro canal que não o da
   * chamada). @type {{ id: number, name: string } | null}
   */
  chatChannel: null,
  name: '',
  muted: false,
  /** @type {MediaStream | null} */ localStream: null,
  /** @type {AudioContext | null} */ audioContext: null,
  /** @type {SpeakingDetector | null} */ speaking: null,
  /** @type {MeshVoiceSession | null} */ session: null,
  /** @type {Map<string, {name: string, muted: boolean, conn: string, speaking: boolean, audio?: HTMLAudioElement}>} */
  participants: new Map(),
  /**
   * Quem transmite o quê na sala (connectionId do servidor → nome e tipos), inclusive nós.
   * Várias pessoas podem transmitir; cada uma, câmera e/ou tela.
   * @type {Map<string, { name: string, camera: boolean, screen: boolean }>}
   */
  streams: new Map(),
  /** Nossas capturas no ar, por tipo. @type {{ camera: MediaStream | null, screen: MediaStream | null }} */
  localVideo: { camera: null, screen: null },
  /** Pedido de transmissão em andamento por tipo (seletor aberto, StartStream pendente). */
  startingStream: { camera: false, screen: false },
  /** @type {{ mimeType: string | null, reason: string } | null} */
  videoCodec: null,
  /** Transmissões de outras pessoas que estou assistindo (connectionIds). Só chega vídeo delas. */
  watching: new Set(),
  /** Quem transmite (nós): connectionIds de quem está assistindo (só eles recebem câmera e tela). */
  viewers: new Set(),
  /** Canto da câmera quando ela vai junto com a tela (cada pessoa arrasta para onde preferir). */
  camCorner: CAM_CORNERS.includes(readPref('voz.camCorner', 'br')) ? readPref('voz.camCorner', 'br') : 'br',
  /** Bipe quando chega mensagem de chat que não está à vista. */
  chatSound: readPref('voz.chatSound', true),
  /** Começar a assistir sozinho quando alguém transmite. */
  autoWatch: readPref('voz.autoWatch', false),
  /** Qualidade escolhida (resolução + FPS) por tipo de transmissão. */
  quality: { camera: loadQuality('camera'), screen: loadQuality('screen') },
  /** Teto de upload de vídeo (bps, 0 = sem limite), dividido entre quem assiste. */
  uploadBudget: loadUploadBudget(),
  /** Mostrar a prévia antes de transmitir, por tipo. */
  alwaysPreview: { camera: readPref('voz.preview.camera', true), screen: readPref('voz.preview.screen', true) },
  /** Tracks de vídeo recebidos de cada peer, por tipo (vazios até a pessoa transmitir). @type {Map<string, { camera?: MediaStreamTrack, screen?: MediaStreamTrack }>} */
  remoteVideo: new Map(),
  /** Bloco ampliado no palco (streamKey(id) ou id de participante), ou null para a grade. @type {string | null} */
  focus: null,
  /** Mostrar blocos de quem não tem vídeo (preferência salva). */
  showNonVideo: readPref('voz.showNonVideo', true),
  /** Câmera escolhida (deviceId) ou null para a padrão. */
  cameraId: savedDevice('videoinput'),
  /** Microfone e saída de áudio escolhidos (deviceId) ou null para o padrão. */
  micId: savedDevice('audioinput'),
  speakerId: savedDevice('audiooutput'),
  /** Volume de saída (0..1) aplicado ao áudio de todos os participantes. */
  outputVolume: readNumberPref('voz.volume', 1),
  /** "Desativar áudio": não ouve ninguém e muta o microfone. */
  deafened: false,
  /** Estado do mute antes de desativar o áudio (restaurado ao reativar). */
  mutedBeforeDeafen: false,
  /** Momento da entrada na sala (para o cronômetro). */
  joinedAt: 0,
  /** @type {ReturnType<typeof setInterval> | undefined} */ timer: undefined,
  /** @type {ReturnType<typeof setTimeout> | undefined} */ toastTimer: undefined,
};

// ---- status ---------------------------------------------------------------

// A mesma mensagem vai para a tela de entrada (#status) e para a sala: informação num aviso
// flutuante (toast) no palco, aviso/erro na faixa do topo. Escrever nos dois garante que um erro
// seguido de leave() (que volta para a tela de entrada) continue visível.
function setStatus(message, level = 'info') {
  ui.status.textContent = message;
  ui.status.dataset.level = level;

  if (level === 'info') {
    showToast(message);
    ui.roomAlert.hidden = true;
  } else {
    ui.roomAlertText.textContent = message;
    ui.roomAlert.dataset.level = level;
    ui.roomAlert.hidden = false;
  }
  log(message, level);
}

// O #toast é uma região role="status" que fica sempre no DOM (só some visualmente): assim o
// leitor de tela anuncia cada texto novo.
function showToast(message) {
  ui.toast.textContent = message;
  ui.toast.dataset.visible = 'true';
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { ui.toast.dataset.visible = 'false'; }, TOAST_MS);
}

function setVoiceState(voice) {
  state.voice = voice;
  ui.voiceState.dataset.state = voice;
  ui.voiceState.textContent = VOICE_STATE_LABELS[voice];
}

function log(message, level = 'info') {
  const item = document.createElement('li');
  item.dataset.level = level;
  item.textContent = `${new Date().toLocaleTimeString()}  ${message}`;
  ui.log.prepend(item);
  while (ui.log.children.length > 50) ui.log.lastChild.remove();
  (level === 'error' ? console.error : console.log)(`[voz] ${message}`);
}

function errorMessage(err) {
  // HubException chega como "An unexpected error occurred invoking 'X' on the server. HubException: <msg>"
  const text = err instanceof Error ? err.message : String(err);
  const match = text.match(/HubException: (.*)$/);
  return match ? match[1] : text;
}

// ---- cronômetro -------------------------------------------------------------

function startTimer() {
  stopTimer();
  ui.callTimer.hidden = false;
  state.joinedAt = Date.now();
  tickTimer();
  state.timer = setInterval(tickTimer, 1000);
}

function stopTimer() {
  clearInterval(state.timer);
  state.timer = undefined;
  ui.callTimer.textContent = '';
  ui.callTimer.hidden = true;
}

function tickTimer() {
  const total = Math.floor((Date.now() - state.joinedAt) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  ui.callTimer.textContent = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  ui.callTimer.dateTime = `PT${total}S`;
}

// ---- participantes --------------------------------------------------------

function upsertParticipant(id, patch) {
  const current = state.participants.get(id) ?? { name: '…', muted: false, conn: 'waiting', speaking: false };
  state.participants.set(id, { ...current, ...patch });
  render();
}

function removeParticipant(id) {
  const p = state.participants.get(id);
  if (!p) return;
  if (p.audio) {
    p.audio.srcObject = null;
    p.audio.remove();
  }
  state.speaking?.unwatch(id);
  state.participants.delete(id);
  state.remoteVideo.delete(id);
  render();
}

function clearRemoteParticipants() {
  for (const id of [...state.participants.keys()]) {
    if (id !== LOCAL_ID) removeParticipant(id);
  }
}

// ---- helpers visuais --------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Ícone do sprite do index.html (ex.: 'i-mic-off'). */
function icon(name, label) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  if (label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}

/** Matiz estável por nome, para diferenciar avatares e blocos. */
function nameHue(name) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) | 0;
  return Math.abs(hash) % 360;
}

function paintAvatar(el, name) {
  el.textContent = [...name][0]?.toUpperCase() ?? '?';
  el.style.background = `hsl(${nameHue(name)} 45% 42%)`;
}

/** É a nossa conexão? (ids do servidor) */
const isSelf = (id) => id === signaling.connectionId;
/** Tipos que estamos transmitindo agora. */
const localKinds = () => KINDS.filter((k) => state.localVideo[k] !== null);
/** Recebo (ou, sendo eu, tenho) o vídeo dessa transmissão? */
const receives = (id) => isSelf(id) || state.watching.has(id);
/** "tela e câmera", "tela" ou "câmera". */
const kindsLabel = (s) => (s.screen && s.camera ? 'tela e câmera' : s.screen ? 'tela' : 'câmera');

/**
 * Transmissão em destaque no cabeçalho (título, qualidade, janela flutuante, parar de assistir):
 * a ampliada; sem nenhuma ampliada, a única que houver.
 */
function headerStreamId() {
  if (isStreamKey(state.focus) && state.streams.has(idOfStreamKey(state.focus))) return idOfStreamKey(state.focus);
  return state.streams.size === 1 ? [...state.streams.keys()][0] : null;
}

/** connectionId do servidor para um id de participante (o local é guardado como LOCAL_ID). */
const serverId = (id) => (id === LOCAL_ID ? signaling.connectionId : id);

// ---- render -----------------------------------------------------------------

function render() {
  renderList();
  renderDock();
  renderStage();
  renderHeader();
}

/** Cabeçalho do palco: a transmissão em destaque + selo de qualidade/AO VIVO; e os botões de canto. */
function renderHeader() {
  const id = headerStreamId();
  const s = id === null ? null : state.streams.get(id);
  ui.streamTitle.hidden = ui.streamBadge.hidden = !s;
  if (s) {
    const local = isSelf(id);
    const name = local ? state.name : s.name;
    paintAvatar(ui.streamTitleAvatar, name);
    ui.streamTitleText.textContent = local ? `Sua ${kindsLabel(s)}` : `Transmissão de ${name}`;
  } else {
    ui.streamQuality.textContent = '';
  }

  ui.stopWatchingBtn.hidden = !(s && !isSelf(id) && state.watching.has(id));
  ui.pipBtn.hidden = !document.pictureInPictureEnabled;
  ui.pipBtn.disabled = !s || !receives(id);
  ui.fullscreenBtn.hidden = !(document.fullscreenEnabled || document.webkitFullscreenEnabled);
}

// ---- qualidade da transmissão (resolução e FPS exibidos) -------------------
//
// Mede o vídeo que ESTE navegador está exibindo: para quem assiste, é o que chega pela rede;
// para quem transmite, é a captura local. Conta quadros com requestVideoFrameCallback; sem
// suporte a ele, mostra só a resolução.

/** Menor janela para calcular o FPS exibido (abaixo disso, poucos quadros distorcem a conta). */
const MIN_FPS_WINDOW_MS = 500;

/** Mede o vídeo principal do bloco `key`; o selo mostra só o da transmissão em destaque. */
function startQualityMeter(video, key) {
  const countsFrames = 'requestVideoFrameCallback' in video;
  let frames = 0;
  let since = performance.now();

  if (countsFrames) {
    const onFrame = () => {
      frames++;
      if (video.isConnected) video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  }

  // Ao voltar para a aba, recomeça a contagem (o tempo escondido não entra na média).
  const restart = () => {
    frames = 0;
    since = performance.now();
  };
  document.addEventListener('visibilitychange', restart);

  // Atualiza uma vez por segundo (inclusive quando não chegam quadros: aí mostra 0FPS).
  const timer = setInterval(() => {
    if (!video.isConnected) {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', restart);
      return;
    }
    const now = performance.now();
    if (document.hidden) {
      // Aba escondida não desenha quadros: medir agora daria "0FPS" falso ao voltar para ela.
      frames = 0;
      since = now;
      return;
    }
    // Janela curta demais (ex.: acabou de voltar para a aba): ainda não deu tempo de chegar um
    // quadro, e a conta daria "0FPS" falso. Espera a próxima medição.
    if (now - since < MIN_FPS_WINDOW_MS) return;
    const fps = Math.round((frames * 1000) / (now - since));
    frames = 0;
    since = now;
    const res = video.videoHeight ? `${video.videoHeight}p` : '';
    const id = headerStreamId();
    if (id !== null && streamKey(id) === key) ui.streamQuality.textContent = res && countsFrames ? `${res} ${fps}FPS` : res;
  }, 1000);
}

// ---- janela flutuante e tela cheia ------------------------------------------

async function togglePictureInPicture() {
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
      return;
    }
    const id = headerStreamId();
    const video = id === null ? null : tiles.get(streamKey(id))?.querySelector('video.tile-main');
    if (video?.srcObject) await video.requestPictureInPicture();
  } catch (err) {
    setStatus(`Não foi possível abrir a janela flutuante: ${errorMessage(err)}`, 'warn');
  }
}

async function toggleFullscreen() {
  const current = document.fullscreenElement ?? document.webkitFullscreenElement;
  try {
    if (current) await (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
    else await (ui.main.requestFullscreen ?? ui.main.webkitRequestFullscreen).call(ui.main);
  } catch (err) {
    setStatus(`Não foi possível usar a tela cheia: ${errorMessage(err)}`, 'warn');
  }
}

function onFullscreenChange() {
  const active = (document.fullscreenElement ?? document.webkitFullscreenElement) === ui.main;
  ui.fullscreenBtn.setAttribute('aria-pressed', String(active));
  ui.fullscreenBtn.title = active ? 'Sair da tela cheia' : 'Tela cheia';
  ui.fullscreenBtn.setAttribute('aria-label', ui.fullscreenBtn.title);
}

// A lista NÃO é uma região aria-live: ela é redesenhada a cada mudança de "falando", e um
// leitor de tela anunciaria tudo de novo. Entradas e saídas são anunciadas pelo #toast.
function renderList() {
  // A lista é recriada: se o foco estava numa linha, devolve à linha nova da mesma pessoa.
  const focusedId = document.activeElement?.closest?.('#participants li[data-id]')?.dataset.id;

  ui.list.replaceChildren(
    ...[...state.participants].map(([id, p]) => {
      const isLocal = id === LOCAL_ID;
      const isStreaming = state.streams.has(serverId(id));

      const li = document.createElement('li');
      li.className = 'participant';
      li.dataset.id = id;
      if (isStreaming) {
        // Quem transmite tem cartão de prévia: abre ao passar o mouse, clicar ou apertar Enter.
        li.classList.add('has-card');
        li.tabIndex = 0;
        li.setAttribute('aria-haspopup', 'dialog');
        li.setAttribute('aria-expanded', String(hoverCard?.isOpenFor(id) ?? false));
        li.title = isLocal ? 'Sua transmissão' : `Ver a transmissão de ${p.name}`;
      }
      li.classList.toggle('speaking', p.speaking && !p.muted);
      li.classList.toggle('muted', p.muted);

      const avatar = document.createElement('span');
      avatar.className = 'avatar';
      avatar.setAttribute('aria-hidden', 'true');
      paintAvatar(avatar, p.name);

      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = p.name;

      li.append(avatar, name);

      if (isLocal) {
        const you = document.createElement('span');
        you.className = 'you';
        you.textContent = 'você';
        li.append(you);
      }

      if (isStreaming) {
        const live = document.createElement('span');
        live.className = 'live-badge';
        live.textContent = 'AO VIVO';
        li.append(live);
      }

      const connLabel = isLocal ? null : STATE_LABELS[p.conn];
      if (connLabel) {
        const conn = document.createElement('span');
        conn.className = 'conn';
        conn.dataset.state = p.conn;
        conn.textContent = connLabel;
        li.append(conn);
      }

      if (p.muted) li.append(icon('i-mic-off', 'mutado'));
      return li;
    }),
  );

  if (focusedId !== undefined) ui.list.querySelector(`li[data-id="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true });
  hoverCard?.refresh();
}

/** Painéis da barra lateral: transmissão, voz (botões) e usuário. */
function renderDock() {
  const n = state.participants.size;
  ui.count.textContent = `${state.channelName} · ${n} ${n === 1 ? 'pessoa' : 'pessoas'}`;

  paintAvatar(ui.selfAvatar, state.name || '?');
  ui.selfName.textContent = state.name;
  ui.selfState.textContent = !state.inRoom ? 'Fora da chamada'
    : state.deafened ? 'Áudio desativado' : state.muted ? 'Mutado' : 'Microfone aberto';
  for (const btn of muteButtons) {
    btn.setAttribute('aria-pressed', String(state.muted));
    btn.title = state.muted ? 'Desmutar' : 'Mutar';
  }

  // Câmera e tela são independentes: dá para ligar as duas (e outras pessoas também transmitem).
  for (const kind of KINDS) {
    const { label } = STREAM_KINDS[kind];
    const mine = state.localVideo[kind] !== null;
    const title = mine ? `Parar de transmitir a ${label}` : `Transmitir ${label}`;
    for (const btn of streamButtons[kind]) {
      btn.classList.toggle('on', mine);
      btn.setAttribute('aria-pressed', String(mine));
      btn.disabled = state.startingStream[kind];
      btn.title = title;
      btn.setAttribute('aria-label', title);
    }
  }

  // Menu da tela: qualidade e prévia sempre; parar/alterar só enquanto você transmite a tela.
  const sharingScreen = state.localVideo.screen !== null;
  ui.menuScreenStop.hidden = ui.menuScreenChange.hidden = ui.menuScreenSep.hidden = !sharingScreen;

  renderQuality();

  const kinds = localKinds();
  ui.streamPanel.hidden = kinds.length === 0;
  if (kinds.length) {
    const kind = STREAM_KINDS[state.localVideo.screen ? 'screen' : 'camera'];
    ui.streamPanelTitle.textContent = kinds.length === 2 ? 'Transmitindo tela e câmera' : kind.title;
    const n = state.viewers.size;
    ui.streamPanelSub.textContent = n === 0 ? 'Ninguém assistindo ainda' : n === 1 ? '1 pessoa assistindo' : `${n} pessoas assistindo`;
    ui.streamPanelIcon.setAttribute('href', kind.icon);
  }
}

// ---- palco ------------------------------------------------------------------
//
// Os blocos são criados uma vez e atualizados no lugar: o render roda a cada mudança de
// "falando" (várias vezes por segundo), e recriar o <video> da transmissão a cada vez faria a
// imagem piscar. Mover um elemento entre containers de forma síncrona não interrompe o vídeo.

/** @type {Map<string, HTMLButtonElement>} */
const tiles = new Map();

/** Blocos exibidos: um por pessoa que transmite e, se a opção estiver ligada, cada participante. */
function stageKeys() {
  const keys = [...state.streams.keys()].map(streamKey);
  return state.showNonVideo ? keys.concat([...state.participants.keys()]) : keys;
}

/** Colunas × linhas da grade para n blocos. */
function gridShape(n) {
  if (narrowScreen.matches) {
    if (n <= 1) return [1, 1];
    const cols = 2;
    return [cols, Math.ceil(n / cols)];
  }
  if (n <= 1) return [1, 1];
  if (n === 2) return [2, 1];
  if (n <= 4) return [2, 2];
  if (n <= 6) return [3, 2];
  return [3, Math.ceil(n / 3)];
}

function renderStage() {
  const keys = stageKeys();
  if (state.focus !== null && !keys.includes(state.focus)) state.focus = null;

  for (const [key, tile] of tiles) {
    if (!keys.includes(key)) {
      if (isStreamKey(key)) {
        for (const video of tile.querySelectorAll('video')) {
          if (document.pictureInPictureElement === video) document.exitPictureInPicture().catch(() => {});
          video.srcObject = null;
        }
      }
      tile.remove();
      tiles.delete(key);
    }
  }

  for (const key of keys) {
    let tile = tiles.get(key);
    if (!tile) {
      tile = isStreamKey(key) ? createStreamTile(key) : createPersonTile(key);
      tiles.set(key, tile);
    }
    if (isStreamKey(key)) updateStreamTile(tile, idOfStreamKey(key));
    else updatePersonTile(tile, key);

    const focused = state.focus === key;
    tile.setAttribute('aria-pressed', String(focused));
    tile.title = focused ? 'Voltar para a grade' : 'Ampliar';
  }

  // Modo chat: o chat ocupa o palco e todos os blocos viram miniaturas no topo.
  const gridKeys = state.chatMode ? [] : state.focus !== null ? [state.focus] : keys;
  const stripKeys = state.chatMode ? keys : state.focus !== null ? keys.filter((k) => k !== state.focus) : [];
  place(ui.stageGrid, gridKeys.map((k) => tiles.get(k)));
  place(ui.stageStrip, stripKeys.map((k) => tiles.get(k)));
  ui.stageStrip.hidden = stripKeys.length === 0;

  const [cols, rows] = gridShape(gridKeys.length);
  ui.stageGrid.style.setProperty('--cols', String(cols));
  ui.stageGrid.style.setProperty('--rows', String(rows));
  ui.stageGrid.dataset.layout = state.focus !== null ? 'focus' : 'grid';
  ui.stageEmpty.hidden = keys.length > 0 || !state.inRoom || state.chatMode;
  hoverCard?.refresh(); // o botão "Assistir" do cartão depende do bloco em destaque
}

/** Deixa em `container` exatamente `els`, nesta ordem, movendo só o que mudou de lugar. */
function place(container, els) {
  els.forEach((el, i) => {
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] ?? null);
  });
  for (const child of [...container.children]) {
    if (!els.includes(child)) child.remove();
  }
}

function createTile(key, className) {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = `tile ${className}`;
  tile.dataset.key = key;
  tile.addEventListener('click', () => {
    // Acabou de arrastar a câmera sobre a tela: não é um clique no bloco.
    if (tile.dataset.dragged) return;
    // Transmissão que ainda não assistimos: o clique começa a assistir (ampliar é o próximo clique).
    if (isStreamKey(key)) {
      const id = idOfStreamKey(key);
      if (state.streams.has(id) && !isSelf(id) && !state.watching.has(id)) {
        setWatching(id, true);
        return;
      }
    }
    // Com o chat aberto, clicar numa miniatura amplia o bloco e recolhe o chat.
    if (state.chatMode) {
      setChatOpen(false, { render: false });
      state.focus = key;
    } else {
      state.focus = state.focus === key ? null : key;
    }
    renderStage();
  });
  return tile;
}

function createPersonTile(id) {
  const tile = createTile(id, 'person');
  const avatar = document.createElement('span');
  avatar.className = 'tile-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  const conn = document.createElement('span');
  conn.className = 'tile-conn';
  const label = document.createElement('span');
  label.className = 'tile-label';
  const name = document.createElement('span');
  name.className = 'tile-name';
  const mic = icon('i-mic-off');
  mic.classList.add('tile-muted');
  label.append(name, mic);
  tile.append(avatar, conn, label);
  return tile;
}

function updatePersonTile(tile, id) {
  const p = state.participants.get(id);
  const isLocal = id === LOCAL_ID;
  const hue = nameHue(p.name);
  const connLabel = isLocal ? null : STATE_LABELS[p.conn];

  tile.style.setProperty('--tile-bg', `hsl(${hue} 32% 24%)`);
  tile.classList.toggle('speaking', p.speaking && !p.muted);
  tile.classList.toggle('muted', p.muted);
  paintAvatar(tile.querySelector('.tile-avatar'), p.name);
  tile.querySelector('.tile-name').textContent = isLocal ? `${p.name} (você)` : p.name;

  const conn = tile.querySelector('.tile-conn');
  conn.hidden = !connLabel;
  conn.textContent = connLabel ?? '';
  conn.dataset.state = p.conn;

  const parts = [isLocal ? `${p.name} (você)` : p.name];
  if (p.muted) parts.push('mutado');
  if (connLabel) parts.push(connLabel);
  tile.setAttribute('aria-label', parts.join(', '));
}

/**
 * Bloco da transmissão de uma pessoa: um vídeo principal (a tela; ou a câmera, se só ela) e, com
 * as duas no ar, a câmera pequena num canto, por cima da tela (arrastável para outro canto).
 */
function createStreamTile(key) {
  const tile = createTile(key, 'stream-tile');
  const newVideo = (className) => {
    const video = document.createElement('video');
    video.className = className;
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    return video;
  };
  const main = newVideo('tile-main');
  const cam = newVideo('tile-cam');
  cam.hidden = true;
  cam.title = 'Arraste para outro canto';
  enableCamDrag(tile, cam);
  const live = document.createElement('span');
  live.className = 'tile-live';
  live.textContent = 'AO VIVO';
  const label = document.createElement('span');
  label.className = 'tile-label';
  const name = document.createElement('span');
  name.className = 'tile-name';
  label.append(name);
  const idle = document.createElement('span');
  idle.className = 'tile-idle';
  const idleText = document.createElement('span');
  idleText.textContent = 'Clique para assistir';
  idle.append(icon('i-screen'), idleText);
  tile.append(main, cam, idle, live, label);
  startQualityMeter(main, key);
  return tile;
}

function updateStreamTile(tile, id) {
  const s = state.streams.get(id);
  const local = isSelf(id);
  const show = receives(id);
  const mainKind = s.screen ? 'screen' : 'camera';
  const overlay = s.screen && s.camera;

  tile.querySelector('.tile-name').textContent = local ? 'Você está transmitindo' : s.name;
  tile.classList.toggle('idle', !show);
  tile.dataset.corner = state.camCorner;
  tile.querySelector('.tile-idle use')?.setAttribute('href', mainKind === 'screen' ? '#i-screen' : '#i-camera');
  const what = kindsLabel(s);
  tile.setAttribute('aria-label', local ? `Sua transmissão (${what}), ao vivo`
    : !show ? `Transmissão de ${s.name} (${what}), ao vivo. Clique para assistir` : `Transmissão de ${s.name} (${what}), ao vivo`);
  if (!show) tile.title = 'Assistir transmissão';

  setVideoSource(tile.querySelector('.tile-main'), show ? streamSource(id, mainKind) : null);
  const cam = tile.querySelector('.tile-cam');
  const camSource = show && overlay ? streamSource(id, 'camera') : null;
  setVideoSource(cam, camSource);
  cam.hidden = camSource === null;
}

/** Vídeo de um tipo da transmissão: quem transmite vê a própria captura; os demais, o track recebido. */
function streamSource(id, kind) {
  if (isSelf(id)) return state.localVideo[kind];
  const track = state.remoteVideo.get(id)?.[kind];
  return track ? new MediaStream([track]) : null;
}

/**
 * Arrastar a câmera (sobre a tela) para outro canto do bloco. Solta no canto mais próximo de onde
 * o ponteiro parou; vale para todas as transmissões e fica salvo neste navegador.
 */
function enableCamDrag(tile, cam) {
  cam.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || cam.hidden) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    cam.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true;
      cam.classList.add('dragging');
      cam.style.translate = `${dx}px ${dy}px`;
    };
    const end = (ev) => {
      cam.removeEventListener('pointermove', move);
      cam.removeEventListener('pointerup', end);
      cam.removeEventListener('pointercancel', end);
      cam.classList.remove('dragging');
      cam.style.translate = '';
      if (!moved || ev.type === 'pointercancel') return;
      // O clique que vem logo depois do arrasto não deve ampliar/reduzir o bloco.
      tile.dataset.dragged = '1';
      setTimeout(() => { delete tile.dataset.dragged; }, 0);
      const r = tile.getBoundingClientRect();
      setCamCorner((ev.clientY < r.top + r.height / 2 ? 't' : 'b') + (ev.clientX < r.left + r.width / 2 ? 'l' : 'r'));
    };
    cam.addEventListener('pointermove', move);
    cam.addEventListener('pointerup', end);
    cam.addEventListener('pointercancel', end);
  });
}

/** Troca a fonte do <video> só se o track mudou (trocar à toa reinicia a imagem). */
function setVideoSource(video, source) {
  const current = video.srcObject;
  const sameSource = current === source
    || (current && source && current.getVideoTracks()[0] === source.getVideoTracks()[0]);
  if (!sameSource) {
    video.srcObject = source;
    if (source) video.play().catch(() => {});
  }
}

function setCamCorner(corner) {
  if (!CAM_CORNERS.includes(corner)) return;
  state.camCorner = corner;
  writePref('voz.camCorner', corner);
  renderStage();
}

// ---- cartão de prévia de quem transmite ----------------------------------------

/** Só quem está transmitindo tem cartão. */
function hasStreamCard(id) {
  return state.participants.has(id) && state.streams.has(serverId(id));
}

/** Pessoa do cartão aberto (id de participante), para o botão "Assistir". */
let cardId = null;

function fillStreamCard(id) {
  cardId = id;
  const p = state.participants.get(id);
  const sid = serverId(id);
  const s = state.streams.get(sid);
  const local = id === LOCAL_ID;
  paintAvatar(ui.streamCardAvatar, p.name);
  ui.streamCardName.textContent = local ? `${p.name} (você)` : p.name;

  // Quem não assiste não recebe vídeo: a prévia só existe para quem já assiste (ou transmite).
  const gets = receives(sid);
  const source = gets && s ? streamSource(sid, s.screen ? 'screen' : 'camera') : null;
  setVideoSource(ui.streamCardVideo, source);
  ui.streamCardWaiting.hidden = source !== null;
  ui.streamCardWaiting.textContent = gets ? 'Conectando vídeo…' : 'Clique em Assistir para ver';

  const enlarged = state.watching.has(sid) && state.focus === streamKey(sid);
  ui.streamCardWatch.hidden = local;
  ui.streamCardWatch.disabled = enlarged;
  ui.streamCardWatchLabel.textContent = enlarged ? 'Assistindo' : 'Assistir transmissão';
  ui.streamCardSelf.hidden = !local;
}

/** "Assistir transmissão" do cartão: começa a receber e amplia no palco. */
function watchStream() {
  hoverCard.hide();
  const sid = cardId === null ? null : serverId(cardId);
  if (sid === null || !state.streams.has(sid)) return;
  setWatching(sid, true);
  if (state.chatMode) setChatOpen(false, { render: false });
  state.focus = streamKey(sid);
  renderStage();
  renderHeader();
  const tile = tiles.get(streamKey(sid));
  if (!tile) return;
  tile.focus({ preventScroll: true });
  // Na tela estreita o palco fica abaixo da lista.
  if (narrowScreen.matches) ui.main.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---- transmissão de vídeo -------------------------------------------------

/**
 * Liga/desliga um tipo (câmera/tela) da transmissão de `id` (servidor). Quem para tudo deixa de
 * transmitir: na próxima vez, cada pessoa escolhe assistir de novo.
 */
function setStream(id, name, kind, on) {
  const before = state.streams.get(id);
  const next = { name: name ?? before?.name ?? '…', camera: false, screen: false, ...before, [kind]: on };
  if (name) next.name = name;
  const was = !!before;
  const now = next.camera || next.screen;
  if (now) state.streams.set(id, next);
  else state.streams.delete(id);
  if (!now && !isSelf(id)) forgetWatching(id);
  render(); // lista (selo AO VIVO), botões, palco e cabeçalho
  if (!was && now && !isSelf(id) && state.autoWatch) setWatching(id, true);
}

/** Para de considerar que assistimos `id` (a transmissão acabou ou a pessoa saiu). */
function forgetWatching(id) {
  state.watching.delete(id);
  const tile = tiles.get(streamKey(id));
  if (document.pictureInPictureElement && tile?.contains(document.pictureInPictureElement)) {
    document.exitPictureInPicture().catch(() => {});
  }
  if (state.focus === streamKey(id)) state.focus = null;
}

/**
 * Começa/para de assistir a transmissão de outra pessoa (câmera e tela juntas). Quem transmite só
 * envia (e codifica) vídeo para quem avisou que está assistindo.
 */
async function setWatching(id, watching) {
  if (!state.streams.has(id) || isSelf(id) || state.watching.has(id) === watching) return;
  if (watching) state.watching.add(id);
  else forgetWatching(id);
  render();
  try {
    await signaling.watchStream(id, watching);
  } catch (err) {
    setStatus(`Não foi possível ${watching ? 'começar a assistir' : 'parar de assistir'}: ${errorMessage(err)}`, 'warn');
  }
}

function setAutoWatch(on) {
  state.autoWatch = on;
  writePref('voz.autoWatch', on);
  if (on) for (const id of state.streams.keys()) setWatching(id, true);
}

function onRemoteVideo(id, kind, track) {
  state.remoteVideo.set(id, { ...state.remoteVideo.get(id), [kind]: track });
  if (state.streams.has(id)) renderStage();
}

/** Botões de câmera/tela: ligam a transmissão daquele tipo ou, se já está no ar, desligam. */
function toggleStream(kind) {
  if (state.localVideo[kind]) stopStream(kind);
  else startStream(kind);
}

/** @param {'screen' | 'camera'} kind */
async function startStream(kind) {
  if (!state.session || state.localVideo[kind] || state.startingStream[kind]) return;

  state.startingStream[kind] = true;
  renderDock();
  const done = () => { state.startingStream[kind] = false; renderDock(); };
  let media;
  try {
    // Pede a mídia primeiro (o seletor precisa do clique); só depois avisa o servidor, para não
    // anunciar à sala uma transmissão que o usuário cancelou no seletor.
    media = await captureVideo(kind);
  } catch (err) {
    done();
    if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
      setStatus(`Não foi possível capturar ${kind === 'screen' ? 'a tela' : 'a câmera'}: ${errorMessage(err)}`, 'error');
    }
    return;
  }

  if (state.alwaysPreview[kind]) {
    media = await previewCapture(kind, media);
    if (!media) {
      // Cancelou a prévia (ou saiu da sala com ela aberta): nada foi enviado à sala.
      done();
      return;
    }
    if (!state.inRoom || !state.session) {
      media.getTracks().forEach((t) => t.stop());
      done();
      return;
    }
  }

  const [track] = media.getVideoTracks();
  track.contentHint = kind === 'screen' ? 'detail' : 'motion';

  try {
    await signaling.startStream(kind);
  } catch (err) {
    media.getTracks().forEach((t) => t.stop());
    done();
    setStatus(`Não foi possível transmitir: ${errorMessage(err)}`, 'error');
    return;
  }

  state.startingStream[kind] = false;
  if (!state.inRoom || !state.session) {
    // Saímos da sala enquanto o servidor respondia.
    media.getTracks().forEach((t) => t.stop());
    renderDock();
    return;
  }

  state.localVideo[kind] = media;
  // "Parar compartilhamento" na barra do navegador (ou a câmera desconectada) também encerra.
  track.onended = () => stopStream(kind);
  // StreamStarted também chega para nós; marcamos já para a prévia aparecer sem esperar.
  setStream(signaling.connectionId, state.name, kind, true);
  await applyStreamBitrate();
  await state.session.setVideoTrack(kind, track);
  setStatus(`Você está transmitindo ${kind === 'screen' ? 'a tela' : 'a câmera'}.`);
}

/** Para um tipo da nossa transmissão (o outro, se estiver no ar, continua). */
async function stopStream(kind, { notifyServer = true } = {}) {
  const media = state.localVideo[kind];
  if (!media) return;
  state.localVideo[kind] = null;

  for (const t of media.getTracks()) {
    t.onended = null;
    t.stop();
  }
  await state.session?.setVideoTrack(kind, null);
  if (localKinds().length === 0) {
    // Próxima transmissão começa sem ninguém assistindo (cada pessoa escolhe de novo).
    await state.session?.clearVideoViewers();
    state.viewers.clear();
  }
  if (signaling.connectionId) setStream(signaling.connectionId, state.name, kind, false);
  else render();
  await applyStreamBitrate(); // o que sobrou fica com o teto todo

  if (notifyServer && signaling.isConnected) {
    try {
      await signaling.stopStream(kind);
    } catch (err) {
      log(`Não foi possível avisar a sala do fim da transmissão: ${errorMessage(err)}`, 'warn');
    }
  }
}

/** Para câmera e tela juntas (cada uma solta a captura na hora, antes de qualquer espera). */
async function stopAllStreams(options) {
  await Promise.all(KINDS.map((kind) => stopStream(kind, options)));
}

/** Captura a tela (seletor do navegador) ou a câmera escolhida. */
async function captureVideo(kind) {
  const constraints = constraintsFor(kind, state.quality[kind]);
  if (kind === 'screen') {
    return navigator.mediaDevices.getDisplayMedia({ video: constraints, audio: false });
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ video: withDevice(constraints, state.cameraId), audio: false });
  } catch (err) {
    if (!state.cameraId || !isMissingDevice(err)) throw err;
    // A câmera escolhida foi desconectada (ou o id mudou): volta para a padrão.
    setStatus('A câmera escolhida não está disponível. Usando a câmera padrão.', 'warn');
    state.cameraId = null;
    saveDevice('videoinput', null);
    return navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
  }
}

/** Mostra a prévia da captura; resolve com a mídia a transmitir, ou null se cancelou. */
async function previewCapture(kind, media) {
  const result = await preview.open({
    kind,
    media,
    quality: state.quality[kind],
    alwaysPreview: state.alwaysPreview[kind],
    recapture: () => captureVideo(kind),
    fillCameras: async (select, current) => {
      const id = current.getVideoTracks()[0]?.getSettings().deviceId ?? state.cameraId;
      await fillDeviceSelect(select, 'videoinput', id); // com permissão, os nomes já aparecem
    },
    onCameraChange: (deviceId) => {
      state.cameraId = deviceId || null;
      saveDevice('videoinput', state.cameraId);
    },
    estimate: (q) => uploadEstimate(q, 0, state.uploadBudget), // ninguém assiste antes de começar
    budget: state.uploadBudget,
    onBudgetChange: (bps) => setUploadBudget(bps),
    onQualityChange: (q) => setQualityPref(kind, q),
    onAlwaysChange: (always) => setAlwaysPreview(kind, always),
    onError: (message) => setStatus(message, 'warn'),
  });
  return result?.media ?? null;
}

/**
 * Troca o vídeo de uma transmissão em andamento (outra tela, outra câmera) sem avisar o servidor
 * nem renegociar: é o mesmo replaceTrack usado para começar/parar.
 */
async function replaceLocalVideo(media, kind) {
  const old = state.localVideo[kind];
  const [track] = media.getVideoTracks();
  track.contentHint = kind === 'screen' ? 'detail' : 'motion';
  track.onended = () => stopStream(kind);

  state.localVideo[kind] = media;
  await state.session?.setVideoTrack(kind, track);
  for (const t of old?.getTracks() ?? []) {
    t.onended = null;
    t.stop();
  }
  render();
}

/** "Alterar a transmissão": abre o seletor de novo e troca a tela sem parar a transmissão. */
async function changeScreen() {
  closeAllMenus();
  if (!state.localVideo.screen) return;
  let media;
  try {
    media = await captureVideo('screen');
  } catch (err) {
    if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
      setStatus(`Não foi possível trocar a tela: ${errorMessage(err)}`, 'error');
    }
    return; // cancelou o seletor: segue transmitindo a tela anterior
  }
  if (!state.localVideo.screen) {
    // A transmissão acabou enquanto o seletor estava aberto.
    media.getTracks().forEach((t) => t.stop());
    return;
  }
  await replaceLocalVideo(media, 'screen');
  setStatus('Transmissão alterada.');
}

/** Câmera escolhida no menu. Se já estamos transmitindo a câmera, troca na hora. */
async function selectCamera(deviceId) {
  state.cameraId = deviceId || null;
  saveDevice('videoinput', state.cameraId);
  if (!state.localVideo.camera) return;
  try {
    let media;
    try {
      media = await captureVideo('camera');
    } catch (err) {
      // Em muitos celulares só uma câmera pode ficar aberta: solta a atual e tenta de novo
      // (quem assiste vê a imagem congelar por um instante).
      if (err?.name !== 'NotReadableError') throw err;
      state.localVideo.camera?.getVideoTracks().forEach((t) => { t.onended = null; t.stop(); });
      media = await captureVideo('camera');
    }
    if (!state.localVideo.camera) {
      media.getTracks().forEach((t) => t.stop());
      return;
    }
    await replaceLocalVideo(media, 'camera');
    setStatus('Câmera trocada.');
  } catch (err) {
    setStatus(`Não foi possível trocar a câmera: ${errorMessage(err)}`, 'error');
    // Se a câmera anterior já foi solta, não há mais o que transmitir: encerra de vez.
    if (state.localVideo.camera?.getVideoTracks().every((t) => t.readyState === 'ended')) await stopStream('camera');
  }
}

function attachRemoteStream(id, stream) {
  const p = state.participants.get(id);
  let audio = p?.audio;
  if (!audio) {
    audio = document.createElement('audio');
    audio.autoplay = true;
    audio.playsInline = true;
    ui.audioSink.append(audio);
  }
  audio.srcObject = stream;
  // Preferências de áudio valem também para quem entra depois.
  audio.volume = state.outputVolume;
  audio.muted = state.deafened;
  if (canPickSpeaker && state.speakerId) {
    audio.setSinkId(state.speakerId).catch(() => log('Saída de áudio escolhida indisponível; usando a padrão.', 'warn'));
  }
  audio.play().catch(() => setStatus('O navegador bloqueou a reprodução de áudio. Clique na página para liberar.', 'warn'));

  upsertParticipant(id, { audio });
  state.speaking?.watch(id, stream);
}

// ---- eventos do servidor --------------------------------------------------

signaling.setHandlers({
  userJoined(id, name) {
    if (!state.inRoom) return;
    upsertParticipant(id, { name });
    setStatus(`${name} entrou na sala`);
    callSystem(`${name} entrou na sala`);
    // Não criamos a conexão aqui: quem entrou é quem manda a offer.
  },
  userLeft(id) {
    const p = state.participants.get(id);
    if (state.viewers.delete(id)) {
      applyStreamBitrate();
      renderDock();
    }
    state.session?.setPeerVideoEnabled(id, false);
    if (state.streams.delete(id)) forgetWatching(id);
    state.session?.removePeer(id);
    removeParticipant(id);
    chat.forget(id);
    if (p) {
      setStatus(`${p.name} saiu da sala`);
      callSystem(`${p.name} saiu da sala`);
    }
  },
  userMuted(id, muted) {
    if (state.participants.has(id)) upsertParticipant(id, { muted });
  },
  streamStarted(id, name, kind) {
    if (!state.inRoom || !KINDS.includes(kind)) return;
    if (state.streams.get(id)?.[kind]) return; // já sabíamos (ex.: a nossa, marcada ao começar)
    setStream(id, name, kind, true);
    if (!isSelf(id)) {
      const what = `${name} começou a transmitir a ${STREAM_KINDS[kind].label}`;
      setStatus(what);
      callSystem(what);
    }
  },
  chatMessage(message) {
    if (state.chatChannel) chat.onMessage(message);
  },
  /** O servidor nos tirou da chamada e/ou do chat (saímos do servidor, ele foi apagado…). */
  kicked(reason) {
    closeChannelChat(); // o servidor já fechou o chat; aqui só limpamos a tela
    // Até recarregar a lista, não abre chat de um servidor que pode ter deixado de existir
    // (o erro chegaria depois e cobriria o aviso).
    holdIdleChat = true;
    const left = state.inRoom ? leave({ notifyServer: false, quiet: true }) : Promise.resolve();
    left.then(async () => {
      holdIdleChat = false;
      setStatus(reason, 'warn');
      try { await serversUi.load(); } catch { /* a lista atualiza no próximo carregamento */ }
    });
  },
  userTyping(id, name) {
    if (state.chatChannel) chat.onTyping(id, name);
  },
  viewerChanged(id, watching) {
    if (localKinds().length === 0) return; // a transmissão acabou no caminho
    if (watching) state.viewers.add(id);
    else state.viewers.delete(id);
    state.session?.setPeerVideoEnabled(id, watching);
    applyStreamBitrate(); // o teto de upload é dividido entre quem assiste
    renderDock();
  },
  streamStopped(id, kind) {
    const s = state.streams.get(id);
    if (!s?.[kind]) return;
    setStream(id, null, kind, false);
    if (!isSelf(id)) {
      const what = `${s.name} parou de transmitir a ${STREAM_KINDS[kind].label}`;
      log(what);
      callSystem(what);
    }
  },
  receiveOffer(fromId, offer) {
    if (!state.participants.has(fromId)) upsertParticipant(fromId, {});
    state.session?.handleOffer(fromId, offer);
  },
  receiveAnswer(fromId, answer) {
    state.session?.handleAnswer(fromId, answer);
  },
  receiveIceCandidate(fromId, candidate) {
    state.session?.handleIceCandidate(fromId, candidate);
  },
});

signaling.onReconnecting(() => {
  if (!state.inRoom) return;
  setVoiceState('reconnecting');
  setStatus('Conexão com o servidor caiu. Reconectando…', 'warn');
  // O servidor já nos tirou da sala; os outros vão fechar as conexões conosco.
  resetSession();
});

signaling.onReconnected(async () => {
  await reopenChat(); // a conexão nova não está em grupo nenhum (e pode ter perdido mensagens)
  if (!state.inRoom) return;
  setStatus('Reconectado. Voltando para a sala…');
  try {
    await enterRoom();
  } catch (err) {
    setStatus(`Não foi possível voltar para a sala: ${errorMessage(err)}`, 'error');
    await leave({ notifyServer: false });
  }
});

signaling.onClose((err) => {
  if (pageClosing) return;
  // A reconexão automática desistiu: sai da chamada e continua tentando ligar de novo (o chat
  // volta sozinho quando conseguir).
  setStatus(`Conexão com o servidor perdida${err ? `: ${err.message}` : ''}. Tentando de novo…`, 'error');
  if (state.inRoom) leave({ notifyServer: false, quiet: true });
  scheduleReconnect();
});

// ---- conexão com o servidor e chat do canal --------------------------------
// A conexão fica ligada enquanto o app está aberto (não só na chamada): é por ela que chega o
// chat do canal, que dá para ler sem entrar na voz.

let pageClosing = false;
/** Saída forçada em andamento (Kicked): showIdle não abre chat até a lista de servidores recarregar. */
let holdIdleChat = false;
/** @type {Promise<void> | null} */
let connecting = null;
let reconnectTimer = 0;
/** Canal cujo chat o servidor confirmou (OpenChat deu certo nesta conexão). */
let chatOpenedId = null;
/** Cada abertura de chat ganha um número: respostas de uma troca antiga são ignoradas. */
let chatSeq = 0;

const isUnauthorized = (err) => /\b401\b|Unauthorized/.test(String(err?.message ?? err));

function ensureConnected() {
  if (signaling.isConnected) return Promise.resolve();
  connecting ??= signaling.start().finally(() => { connecting = null; });
  return connecting;
}

function scheduleReconnect(delay = 3000) {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(async () => {
    try {
      await ensureConnected();
      await reopenChat();
      setStatus('Conexão com o servidor restabelecida.');
    } catch (err) {
      if (isUnauthorized(err)) location.replace('/auth.html?modo=entrar');
      else scheduleReconnect(Math.min(delay * 2, 30000));
    }
  }, delay);
}

/** Abre o chat do canal (sem entrar na chamada). Se já está aberto, não faz nada. */
async function openChannelChat(channel) {
  if (state.chatChannel?.id === channel.id && chatOpenedId === channel.id) return;
  const seq = ++chatSeq;
  state.chatChannel = { id: channel.id, name: channel.name };
  chatOpenedId = null;
  chat.reset();
  renderChatChannel();
  try {
    await ensureConnected();
    await signaling.openChat(channel.id);
  } catch (err) {
    if (seq !== chatSeq) return;
    if (isUnauthorized(err)) {
      location.replace('/auth.html?modo=entrar');
      return;
    }
    setStatus(`Não foi possível abrir o chat de ${channel.name}: ${errorMessage(err)}`, 'error');
    if (!signaling.isConnected) scheduleReconnect();
    return;
  }
  if (seq !== chatSeq) return; // trocou de canal no meio
  chatOpenedId = channel.id;
  chat.start(channel.name); // histórico (os erros aparecem no próprio chat)
}

/** Fecha o chat (sem servidor, ou o servidor nos tirou). */
function closeChannelChat() {
  chatSeq++;
  state.chatChannel = null;
  chatOpenedId = null;
  chat.reset();
  renderChatChannel();
  if (signaling.isConnected) signaling.closeChat().catch(() => {});
}

/** Depois de reconectar: abre de novo o mesmo chat e recarrega o histórico. */
async function reopenChat() {
  chatOpenedId = null;
  if (state.chatChannel) await openChannelChat(state.chatChannel);
}

function renderChatChannel() {
  ui.chatTitle.textContent = state.chatChannel ? state.chatChannel.name : 'Chat';
  if (!state.inRoom) ui.channelTitle.textContent = state.chatChannel?.name ?? serversUi?.current?.name ?? '';
  renderChannels();
}

/**
 * Fora da chamada: o palco mostra o chat de um canal do servidor escolhido (o que já estava
 * aberto, se for deste servidor; senão o primeiro canal de voz).
 */
function showIdle() {
  if (state.inRoom) return;
  if (holdIdleChat) {
    renderChatChannel();
    setChatOpen(false);
    return;
  }
  const server = serversUi?.current ?? null;
  if (!server) {
    if (state.chatChannel) closeChannelChat();
  } else if (!server.channels.some((c) => c.id === state.chatChannel?.id)) {
    const first = server.channels.find((c) => c.kind === 'voice');
    if (first) openChannelChat(first);
    else if (state.chatChannel) closeChannelChat();
  }
  renderChatChannel();
  setChatOpen(state.chatChannel !== null);
}

/** Linha de sistema da chamada ("X entrou"), só se o chat aberto é o do canal da chamada. */
function callSystem(text) {
  if (state.inRoom && state.chatChannel?.id === Number(state.room)) chat.system(text);
}

// ---- fluxo principal ------------------------------------------------------

function createSession() {
  return new MeshVoiceSession({
    signaling,
    localStream: state.localStream,
    iceServers: ICE_SERVERS,
    onPeerState(id, conn) {
      if (!state.participants.has(id)) return;
      upsertParticipant(id, { conn });
      if (conn === 'connected') log(`Áudio conectado com ${state.participants.get(id).name}`);
    },
    onRemoteStream: attachRemoteStream,
    onRemoteVideo,
    // Trocado ao começar/parar cada transmissão e quando alguém começa/para de assistir.
    videoMaxBitrate: { camera: bitrateFor(state.quality.camera), screen: bitrateFor(state.quality.screen) },
    preferredVideoCodec: state.videoCodec?.mimeType ?? null,
    onPeerFailed(id) {
      const name = state.participants.get(id)?.name ?? id;
      setStatus(
        `Não foi possível conectar o áudio com ${name}. Em algumas redes (NAT simétrico, firewall corporativo, 4G) é preciso um servidor TURN — configure em js/config.js.`,
        'error',
      );
    },
    onError(id, err) {
      log(`Erro de sinalização com ${state.participants.get(id)?.name ?? id}: ${errorMessage(err)}`, 'error');
    },
  });
}

/** Entra (ou reentra, após reconexão) na sala com a conexão SignalR atual. */
async function enterRoom() {
  resetSession();
  setVoiceState('connecting');
  state.videoCodec = await videoCodecChoice;
  log(`Codec de vídeo: ${state.videoCodec.reason}`);
  state.session = createSession();

  const { participants: existing } = await signaling.joinRoom(Number(state.room));
  for (const p of existing) {
    upsertParticipant(p.connectionId, { name: p.name, muted: p.muted });
    // Retrato do que cada um transmitia na entrada (StreamStarted pode ter chegado antes: somar).
    for (const kind of KINDS) {
      if (p[kind] && !state.streams.get(p.connectionId)?.[kind]) setStream(p.connectionId, p.name, kind, true);
    }
  }
  if (state.muted) await signaling.setMuted(true);

  // Nós acabamos de entrar: somos quem manda as offers.
  await state.session.connectTo(existing.map((p) => p.connectionId));

  setVoiceState('connected');
  // Na chamada, o chat é o do canal dela (não segura a entrada: erros aparecem no chat).
  openChannelChat({ id: Number(state.room), name: state.channelName });
  setStatus(existing.length === 0
    ? `Você está em ${state.channelName}. Aguardando mais alguém…`
    : `Você está em ${state.channelName} com ${existing.length} ${existing.length === 1 ? 'pessoa' : 'pessoas'}.`);
}

/** Clique num canal de voz: entra na chamada (saindo antes de outro canal, se estiver em um). */
async function join(server, channel) {
  const name = state.name; // vem da conta (o servidor também usa a da sessão)
  if (!name || !channel || state.joining) return;
  if (state.inRoom) await leave({ quiet: true });

  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setStatus('O microfone só funciona em HTTPS ou em http://localhost. Abra a página por um desses endereços.', 'error');
    return;
  }

  // O AudioContext precisa nascer ANTES de qualquer await: o Safari só considera o clique
  // como gesto do usuário de forma síncrona. Depois do await, resume() pode ficar travado.
  const audioContext = new AudioContext();
  audioContext.resume().catch(() => {});

  setJoining(true);
  setStatus('Pedindo acesso ao microfone…');

  try {
    state.localStream = await captureMic();
    watchMicEnded(state.localStream);
  } catch (err) {
    setJoining(false);
    audioContext.close().catch(() => {});
    const reason = err?.name === 'NotAllowedError'
      ? 'permissão negada. Libere o microfone nas configurações do site.'
      : err?.name === 'NotFoundError' ? 'nenhum microfone encontrado.' : errorMessage(err);
    setStatus(`Não foi possível usar o microfone: ${reason}`, 'error');
    return;
  }

  state.audioContext = audioContext;
  state.speaking = new SpeakingDetector(state.audioContext, (id, speaking) => {
    if (state.participants.has(id)) upsertParticipant(id, { speaking });
  });

  state.name = name;
  state.room = String(channel.id);
  state.channelName = channel.name;
  state.muted = false;
  state.focus = null;
  state.inRoom = true;
  setChatOpen(false, { render: false }); // a chamada começa em grade

  upsertParticipant(LOCAL_ID, { name, muted: false, conn: 'local' });
  state.speaking.watch(LOCAL_ID, state.localStream);

  ui.channelTitle.textContent = channel.name;
  ui.roomAlert.hidden = true;
  ui.roomView.classList.remove('idle');
  setVoiceState('connecting');
  startTimer();
  renderChannels();

  try {
    setStatus('Conectando ao servidor…');
    await ensureConnected();
    await enterRoom();
    setJoining(false);
  } catch (err) {
    setJoining(false);
    // Sessão vencida (o hub exige login): volta para a tela de entrar.
    if (isUnauthorized(err)) {
      location.replace(`/auth.html?modo=entrar&servidor=${server.id}`);
      return;
    }
    const message = `Não foi possível entrar: ${errorMessage(err)}`;
    await leave({ notifyServer: false, quiet: true });
    setStatus(message, 'error');
  }
}

function setJoining(joining) {
  state.joining = joining;
  ui.joinCallBtn.disabled = joining;
  renderChannels();
}

/** Lista de canais + cronômetro e participantes debaixo do canal da chamada. */
function renderChannels() {
  serversUi?.renderChannels();
}

function placeChannelExtras() {
  const li = state.inRoom ? document.querySelector(`#channel-list li[data-channel-id="${state.room}"]`) : null;
  if (li) {
    li.querySelector('.channel-btn')?.append(ui.callTimer);
    li.append(ui.list);
  } else {
    document.querySelector('.channels').append(ui.callTimer, ui.list);
  }
}

function resetSession() {
  // O servidor encerra a transmissão sozinho quando saímos ou caímos; aqui só soltamos a captura.
  stopAllStreams({ notifyServer: false });
  state.session?.close();
  state.session = null;
  state.streams.clear();
  state.watching.clear();
  state.viewers.clear();
  state.remoteVideo.clear();
  clearRemoteParticipants();
  render();
}

async function leave({ notifyServer = true, quiet = false } = {}) {
  const wasInRoom = state.inRoom;
  state.inRoom = false;
  preview.cancel(); // prévia aberta: encerra a captura sem transmitir
  stats.hide();
  setChatOpen(false, { render: false }); // o chat continua aberto; fora da chamada ele ocupa o palco
  closeAllMenus();
  stopLevelMeter();
  state.deafened = false;
  ui.optDeafen.checked = false;

  if (notifyServer && signaling.isConnected) {
    try { await signaling.leaveRoom(); } catch { /* vamos desconectar de qualquer jeito */ }
  }

  resetSession();
  removeParticipant(LOCAL_ID);
  stopTimer();
  state.speaking?.stop();
  state.speaking = null;
  state.localStream?.getTracks().forEach((t) => t.stop());
  state.localStream = null;
  await state.audioContext?.close().catch(() => {});
  state.audioContext = null;

  // Em tela cheia, a área da sala continuaria ocupando a tela depois de escondida.
  if ((document.fullscreenElement ?? document.webkitFullscreenElement) === ui.main) {
    try {
      await (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
    } catch { /* já saiu */ }
  }

  // Fora da chamada: continua no servidor, com a lista de canais e o chat no palco.
  state.room = '';
  ui.roomView.classList.add('idle');
  showIdle();
  if (wasInRoom && notifyServer && !quiet) setStatus('Você saiu do canal.');
}

/** Botão de mute. Com o áudio desativado, desmutar também reativa o áudio (como no Discord). */
async function toggleMute() {
  if (!state.localStream) return;
  if (state.deafened) {
    await setDeafened(false, { restoreMute: false });
    await setMuted(false);
  } else {
    await setMuted(!state.muted);
  }
}

async function setMuted(muted) {
  if (!state.localStream || state.muted === muted) return;
  state.muted = muted;
  // enabled=false manda silêncio sem renegociar a conexão.
  state.localStream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
  upsertParticipant(LOCAL_ID, { muted });

  try {
    await signaling.setMuted(muted);
  } catch (err) {
    log(`Não foi possível avisar a sala sobre o mute: ${errorMessage(err)}`, 'warn');
  }
}

/**
 * "Desativar áudio": silencia o áudio de todos e muta o microfone. Só local: a sala vê você como
 * "mutado" (pelo aviso de mute que já existe), não como "áudio desativado".
 */
async function setDeafened(deafened, { restoreMute = true } = {}) {
  if (state.deafened === deafened) return;
  state.deafened = deafened;
  for (const p of state.participants.values()) {
    if (p.audio) p.audio.muted = deafened;
  }
  ui.optDeafen.checked = deafened;
  if (deafened) {
    state.mutedBeforeDeafen = state.muted;
    await setMuted(true);
  } else if (restoreMute) {
    await setMuted(state.mutedBeforeDeafen);
  }
  render();
  setStatus(deafened ? 'Áudio desativado: você não ouve ninguém e está mutado.' : 'Áudio reativado.');
}

// ---- dispositivos de áudio ----------------------------------------------------

/** Abre o microfone escolhido; se ele não existir mais, usa o padrão. */
async function captureMic() {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: withDevice(AUDIO_CONSTRAINTS, state.micId), video: false });
  } catch (err) {
    if (!state.micId || !isMissingDevice(err)) throw err;
    log('O microfone escolhido não está disponível; usando o padrão.', 'warn');
    state.micId = null;
    saveDevice('audioinput', null);
    return navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS, video: false });
  }
}

/** Microfone desconectado no meio da chamada (ex.: fone Bluetooth desligou): volta para o padrão. */
function watchMicEnded(stream) {
  for (const track of stream.getAudioTracks()) {
    track.onended = () => {
      if (!state.inRoom || state.localStream !== stream) return;
      setStatus('O microfone foi desconectado. Tentando o microfone padrão…', 'warn');
      switchMic(null, { announce: false });
    };
  }
}

/** Troca o microfone durante a chamada (sem renegociar), mantendo mute e indicador de fala. */
async function switchMic(deviceId, { announce = true } = {}) {
  state.micId = deviceId || null;
  saveDevice('audioinput', state.micId);
  if (!state.localStream) return;

  let stream;
  try {
    stream = await captureMic();
  } catch (err) {
    setStatus(`Não foi possível usar esse microfone: ${errorMessage(err)}`, 'error');
    if (ui.menuMic.matches(':popover-open')) refreshMicMenu();
    return;
  }
  if (!state.inRoom || !state.localStream) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }

  const old = state.localStream;
  stream.getAudioTracks().forEach((t) => { t.enabled = !state.muted; });
  watchMicEnded(stream);
  state.localStream = stream;
  await state.session?.replaceAudioTrack(stream);
  state.speaking?.watch(LOCAL_ID, stream);
  for (const t of old.getTracks()) {
    t.onended = null;
    t.stop();
  }
  if (ui.menuMic.matches(':popover-open')) startLevelMeter();

  const label = stream.getAudioTracks()[0]?.label;
  if (announce) setStatus(label ? `Microfone: ${label}` : 'Microfone trocado.');
  else setStatus(label ? `Usando o microfone: ${label}` : 'Usando o microfone padrão.');
}

async function selectSpeaker(deviceId) {
  state.speakerId = deviceId || null;
  saveDevice('audiooutput', state.speakerId);
  const results = await Promise.allSettled([...state.participants.values()]
    .filter((p) => p.audio)
    .map((p) => p.audio.setSinkId(state.speakerId ?? '')));
  if (results.some((r) => r.status === 'rejected')) {
    setStatus('Não foi possível usar essa saída de áudio.', 'error');
  }
}

function setOutputVolume(volume) {
  state.outputVolume = volume;
  writePref('voz.volume', volume);
  for (const p of state.participants.values()) {
    if (p.audio) p.audio.volume = volume;
  }
  ui.outputVolumeValue.textContent = `${Math.round(volume * 100)}%`;
}

async function refreshMicMenu() {
  const currentMic = state.localStream?.getAudioTracks()[0]?.getSettings().deviceId;
  await fillDeviceSelect(ui.micSelect, 'audioinput', currentMic ?? state.micId);
  ui.speakerField.hidden = !canPickSpeaker;
  ui.speakerHint.hidden = canPickSpeaker;
  if (canPickSpeaker) await fillDeviceSelect(ui.speakerSelect, 'audiooutput', state.speakerId ?? 'default');
  ui.outputVolume.value = String(Math.round(state.outputVolume * 100));
  ui.outputVolumeValue.textContent = `${Math.round(state.outputVolume * 100)}%`;
  ui.optDeafen.checked = state.deafened;
  repositionMenu(ui.menuMic);
}

// ---- medidor de nível do microfone (só com o painel aberto) --------------------

const levelMeter = { source: null, analyser: null, buffer: null, raf: 0 };

function buildLevelMeter() {
  ui.micLevel.replaceChildren(...Array.from({ length: LEVEL_SEGMENTS }, () => document.createElement('span')));
}

function startLevelMeter() {
  stopLevelMeter();
  if (!state.audioContext || !state.localStream) return;
  const source = state.audioContext.createMediaStreamSource(state.localStream);
  const analyser = state.audioContext.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  Object.assign(levelMeter, { source, analyser, buffer: new Float32Array(analyser.fftSize) });

  const segments = [...ui.micLevel.children];
  const tick = () => {
    analyser.getFloatTimeDomainData(levelMeter.buffer);
    let sum = 0;
    for (const s of levelMeter.buffer) sum += s * s;
    const rms = Math.sqrt(sum / levelMeter.buffer.length);
    // Escala em dB (-60 dB = vazio, 0 dB = cheio), como os medidores de áudio costumam mostrar.
    const level = rms > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(rms) + 60) / 60)) : 0;
    const lit = Math.round(level * LEVEL_SEGMENTS);
    segments.forEach((seg, i) => seg.classList.toggle('on', i < lit));
    ui.micLevel.setAttribute('aria-valuenow', String(Math.round(level * 100)));
    levelMeter.raf = requestAnimationFrame(tick);
  };
  tick();
}

function stopLevelMeter() {
  cancelAnimationFrame(levelMeter.raf);
  levelMeter.source?.disconnect();
  Object.assign(levelMeter, { source: null, analyser: null, buffer: null, raf: 0 });
  for (const seg of ui.micLevel.children) seg.classList.remove('on');
  ui.micLevel.setAttribute('aria-valuenow', '0');
}

// ---- painéis (popovers) -----------------------------------------------------

/** Preenche o painel que está abrindo com o estado atual. */
async function onMenuOpen(menu) {
  if (menu === ui.menuMore) {
    ui.optGrid.checked = state.focus === null;
    ui.optNonvideo.checked = state.showNonVideo;
    ui.optStats.checked = stats.isOpen;
    ui.optAutowatch.checked = state.autoWatch;
    ui.optChatSound.checked = state.chatSound;
  } else if (menu === ui.menuCamera) {
    syncQualityControls('camera');
    await refreshCameraList();
  } else if (menu === ui.menuScreen) {
    syncQualityControls('screen');
  } else if (menu === ui.menuMic) {
    startLevelMeter();
    await refreshMicMenu();
  }
}

function onMenuClose(menu) {
  if (menu === ui.menuMic) stopLevelMeter();
}

async function refreshCameraList() {
  const current = state.localVideo.camera?.getVideoTracks()[0]?.getSettings().deviceId ?? null;
  const { labeled } = await fillDeviceSelect(ui.cameraSelect, 'videoinput', current ?? state.cameraId);
  ui.cameraHint.hidden = labeled;
  repositionMenu(ui.menuCamera);
}

function setGridView(grid) {
  if (state.chatMode) setChatOpen(false, { render: false });
  if (grid) {
    state.focus = null;
  } else {
    // Sem grade = um bloco em destaque: a transmissão, se houver; senão outra pessoa.
    const keys = stageKeys();
    state.focus = keys.find(isStreamKey) ?? keys.find((k) => k !== LOCAL_ID) ?? keys[0] ?? null;
  }
  renderStage();
  ui.optGrid.checked = state.focus === null; // nada para destacar → continua em grade
}

function setShowNonVideo(show) {
  state.showNonVideo = show;
  writePref('voz.showNonVideo', show);
  renderStage();
  ui.optGrid.checked = state.focus === null;
}

/** ⋯ → Convidar pessoas: abre a janela de convite do servidor atual. */
function copyInvite() {
  closeAllMenus();
  serversUi.openInvite();
}

async function signOut() {
  closeAllMenus();
  if (state.inRoom) await leave();
  try { await apiLogout(); } catch { /* a sessão some do mesmo jeito ao recarregar */ }
  location.replace('/auth.html?modo=entrar');
}

// ---- qualidade e prévia ---------------------------------------------------

/** Preenche os selects e a caixa de prévia do menu do tipo com o estado atual. */
function syncQualityControls(kind) {
  const c = qualityControls[kind];
  fillQualitySelects(c.resolution, c.fps, kind, state.quality[kind]);
  fillBudgetSelect(c.budget, state.uploadBudget);
  c.preview.checked = state.alwaysPreview[kind];
  renderQuality();
}

/** Estimativa de upload nos menus (muda com a qualidade, o teto e quantas pessoas assistem). */
function renderQuality() {
  const per = streamBitrates();
  for (const kind of KINDS) {
    const onAir = state.localVideo[kind] !== null;
    qualityControls[kind].estimate.textContent = onAir
      ? uploadEstimate(state.quality[kind], state.viewers.size, state.uploadBudget, per[kind])
      : uploadEstimate(state.quality[kind], 0, state.uploadBudget);
  }
  preview.refresh();
}

/** Limite de envio por pessoa de cada vídeo no ar (câmera e tela dividem o teto; a tela tem prioridade). */
function streamBitrates() {
  const q = { camera: null, screen: null };
  for (const kind of localKinds()) q[kind] = state.quality[kind];
  return perViewerBitrates(q, state.viewers.size, state.uploadBudget);
}

/**
 * Aplica os limites de envio: o da qualidade, dividido pelo teto de upload entre quem está
 * assistindo e entre câmera e tela. Recalculado quando alguém começa/para de assistir.
 */
async function applyStreamBitrate() {
  if (!state.session || localKinds().length === 0) return;
  const per = streamBitrates();
  await state.session.setVideoMaxBitrate(Object.fromEntries(localKinds().map((k) => [k, per[k]])));
}

async function setUploadBudget(bps) {
  state.uploadBudget = bps;
  saveUploadBudget(bps);
  for (const kind of ['camera', 'screen']) fillBudgetSelect(qualityControls[kind].budget, bps);
  renderQuality();
  await applyStreamBitrate();
}

function setQualityPref(kind, q) {
  state.quality[kind] = normalizeQuality(kind, q);
  saveQuality(kind, state.quality[kind]);
  renderQuality();
}

/**
 * Qualidade escolhida no menu. Se esse tipo está no ar, aplica na hora: novo teto de captura
 * (applyConstraints, sem recapturar) e novo limite de envio em todas as conexões.
 */
async function changeQuality(kind, q) {
  setQualityPref(kind, q);
  const quality = state.quality[kind];
  if (!state.localVideo[kind]) return;
  const [track] = state.localVideo[kind].getVideoTracks();
  try {
    await track.applyConstraints(constraintsFor(kind, quality));
  } catch (err) {
    setStatus(`Não foi possível aplicar ${qualityLabel(quality)}: ${errorMessage(err)}`, 'warn');
    return;
  }
  await applyStreamBitrate();
  setStatus(`Qualidade da ${STREAM_KINDS[kind].label}: ${qualityLabel(quality)}.`);
}

function setAlwaysPreview(kind, always) {
  state.alwaysPreview[kind] = always;
  writePref(`voz.preview.${kind}`, always);
  qualityControls[kind].preview.checked = always;
}

// ---- preferências ---------------------------------------------------------

function readPref(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === 'true';
  } catch {
    return fallback;
  }
}

function writePref(key, value) {
  try { localStorage.setItem(key, String(value)); } catch { /* storage indisponível */ }
}

function readNumberPref(key, fallback) {
  try {
    const value = Number.parseFloat(localStorage.getItem(key) ?? '');
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
  } catch {
    return fallback;
  }
}

/** Sem sessão, vai para a tela de conta (preservando a sala do link). */
async function boot() {
  let auth;
  try {
    auth = await getAuthState();
  } catch (err) {
    setStatus(err.message, 'error');
    return;
  }
  const params = new URLSearchParams(location.search);
  if (!auth.user) {
    const q = new URLSearchParams({ modo: auth.setupRequired ? 'configurar' : 'entrar' });
    if (params.get('servidor')) q.set('servidor', params.get('servidor'));
    location.replace(`/auth.html?${q}`);
    return;
  }
  state.name = auth.user.displayName;
  renderDock();
  ui.joinView.hidden = true;
  ui.roomView.hidden = false;
  let saved = null;
  try { saved = localStorage.getItem('voz.server'); } catch { /* sem storage */ }
  try {
    await serversUi.load(params.get('servidor') ?? saved);
  } catch (err) {
    setStatus(`Não foi possível carregar seus servidores: ${errorMessage(err)}`, 'error');
  }
}

/** Servidor escolhido na barra (a chamada, se houver, continua no canal dela). */
function onSelectServer(server) {
  ui.roomView.classList.toggle('no-servers', !server);
  showIdle(); // na chamada, nada muda: o chat continua o da chamada
}

const serversUi = createServersUi({
  onSelect: onSelectServer,
  onJoinChannel: (server, channel) => join(server, channel),
  onOpenChat: (server, channel) => {
    openChannelChat(channel);
    if (state.inRoom) setChatOpen(true, { focus: true });
    else { renderChatChannel(); setChatOpen(true); chat.focusInput(); }
  },
  activeChannelId: () => (state.inRoom ? Number(state.room) : null),
  chatChannelId: () => state.chatChannel?.id ?? null,
  joining: () => state.joining,
  paintAvatar,
  onStatus: (message, level) => setStatus(message, level),
  afterChannels: placeChannelExtras,
});
for (const btn of muteButtons) btn.addEventListener('click', toggleMute);
for (const btn of [ui.leaveBtn, ui.barLeave]) btn.addEventListener('click', () => leave());
for (const kind of ['camera', 'screen']) {
  for (const btn of streamButtons[kind]) btn.addEventListener('click', () => toggleStream(kind));
}
ui.pipBtn.addEventListener('click', togglePictureInPicture);
ui.fullscreenBtn.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', onFullscreenChange);
document.addEventListener('webkitfullscreenchange', onFullscreenChange);
ui.stopStreamBtn.addEventListener('click', () => stopAllStreams());
ui.roomAlertClose.addEventListener('click', () => { ui.roomAlert.hidden = true; });
narrowScreen.addEventListener('change', renderStage);
document.addEventListener('keydown', (e) => {
  // Esc com a janela de prévia aberta: é dela (cancela a prévia), não do palco.
  if (e.key === 'Escape' && preview.isOpen) return;
  // Esc com o cartão de prévia aberto fecha só o cartão.
  if (e.key === 'Escape' && hoverCard.isOpen()) {
    hoverCard.hide({ restoreFocus: true });
    return;
  }
  // Esc sai do modo ampliado — mas não quando o Esc é para fechar um painel aberto ou sair de um
  // campo. Checa o painel ABERTO, não só "foco dentro de um painel": logo depois de fechar, o
  // foco ainda fica um instante no botão escondido, e um segundo Esc rápido seria ignorado.
  if (e.key !== 'Escape' || state.focus === null) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement
    || e.target.closest?.('.menu:popover-open')) return;
  state.focus = null;
  renderStage();
});

buildLevelMeter();
setupMenus({ onOpen: onMenuOpen, onClose: onMenuClose });
hoverCard = setupHoverCard({
  list: ui.list,
  card: ui.streamCard,
  canShow: hasStreamCard,
  fill: fillStreamCard,
  onHide: () => { ui.streamCardVideo.srcObject = null; },
});
ui.streamCardWatch.addEventListener('click', watchStream);
const stats = createStatsPanel({
  panel: $('stats-panel'),
  summary: $('stats-summary'),
  peers: $('stats-peers'),
  close: $('stats-close'),
  getSession: () => state.session,
  nameOf: (id) => state.participants.get(id)?.name ?? id,
  note: () => `Codec preferido: ${state.videoCodec?.reason ?? '—'}`,
  onClose: () => { ui.optStats.checked = false; },
});
// ---- chat de texto ----
const chat = createChat({
  els: {
    scroll: $('chat-scroll'),
    list: $('chat-list'),
    more: $('chat-more'),
    start: $('chat-start'),
    startRoom: $('chat-start-room'),
    newBelow: $('chat-new'),
    typing: $('chat-typing'),
    form: $('chat-form'),
    input: $('chat-input'),
    error: $('chat-error'),
  },
  send: (text) => signaling.sendChatMessage(text),
  loadHistory: (beforeId) => signaling.getChatHistory(beforeId),
  typing: () => signaling.typing(),
  myConnectionId: () => signaling.connectionId,
  paintAvatar,
  onUnreadChange: renderChatUnread,
  onIncoming: ({ unseen }) => { if (unseen) playMessageSound(); },
  errorMessage,
});

let lastMessageSound = 0;
/**
 * "Plim" curto (dois tons) para mensagem que não está à vista (chat fechado, aba escondida ou
 * rolado para cima). Respeita a opção do menu ⋯, o "Desativar áudio" e o volume de saída.
 */
function playMessageSound() {
  const ctx = state.audioContext;
  const now = Date.now();
  if (!state.chatSound || state.deafened || !ctx || ctx.state === 'closed' || now - lastMessageSound < 1500) return;
  lastMessageSound = now;
  ctx.resume().catch(() => {});
  const t = ctx.currentTime;
  const gain = ctx.createGain();
  gain.connect(ctx.destination);
  const peak = 0.08 * state.outputVolume;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
  for (const [freq, start] of [[880, 0], [1320, 0.07]]) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    osc.connect(gain);
    osc.start(t + start);
    osc.stop(t + start + 0.15);
  }
}

function renderChatUnread(count) {
  ui.chatUnread.hidden = count === 0;
  ui.chatUnread.textContent = count > 99 ? '99+' : String(count);
  ui.chatToggle.setAttribute('aria-label', count ? `Chat (${count} não lidas)` : 'Chat');
}

/**
 * Abre/fecha o chat no palco. Aberto: ocupa o lugar da grade e os blocos viram miniaturas no
 * topo (o bloco ampliado volta para a faixa). Fechado: volta para a grade.
 */
function setChatOpen(open, { focus = false, render = true } = {}) {
  state.chatMode = open;
  if (open) state.focus = null;
  ui.main.classList.toggle('chat-mode', open);
  ui.chatToggle.setAttribute('aria-expanded', String(open));
  ui.chatToggle.title = open ? 'Fechar chat' : 'Abrir chat';
  // Primeiro o palco (a faixa de miniaturas muda a altura do chat), depois o chat rola até o fim.
  if (render) renderStage();
  chat.setOpen(open);
  if (open && focus) chat.focusInput();
  if (!open && focus) ui.chatToggle.focus({ preventScroll: true });
}

setChatOpen(false);
ui.chatToggle.addEventListener('click', () => setChatOpen(!state.chatMode, { focus: true }));
ui.chatClose.addEventListener('click', () => setChatOpen(false, { focus: true }));
$('chat-panel').addEventListener('keydown', (e) => {
  // Esc dentro do chat recolhe o chat (volta para a grade).
  if (e.key === 'Escape' && state.inRoom) setChatOpen(false, { focus: true });
});

ui.optChatSound.addEventListener('change', () => {
  state.chatSound = ui.optChatSound.checked;
  writePref('voz.chatSound', state.chatSound);
});
ui.optAutowatch.addEventListener('change', () => setAutoWatch(ui.optAutowatch.checked));
ui.stopWatchingBtn.addEventListener('click', () => {
  const id = headerStreamId();
  if (id !== null) setWatching(id, false);
});
ui.optStats.addEventListener('change', () => (ui.optStats.checked ? stats.show() : stats.hide()));
for (const kind of ['camera', 'screen']) {
  const c = qualityControls[kind];
  const onChange = () => changeQuality(kind, qualityFromSelects(c.resolution, c.fps));
  c.resolution.addEventListener('change', onChange);
  c.fps.addEventListener('change', onChange);
  c.preview.addEventListener('change', () => setAlwaysPreview(kind, c.preview.checked));
  c.budget.addEventListener('change', () => setUploadBudget(Number(c.budget.value)));
}
ui.micSelect.addEventListener('change', () => switchMic(ui.micSelect.value));
ui.speakerSelect.addEventListener('change', () => selectSpeaker(ui.speakerSelect.value));
ui.outputVolume.addEventListener('input', () => setOutputVolume(Number(ui.outputVolume.value) / 100));
ui.optDeafen.addEventListener('change', () => setDeafened(ui.optDeafen.checked));
ui.menuScreenStop.addEventListener('click', () => { closeAllMenus(); stopStream('screen'); });
ui.menuScreenChange.addEventListener('click', changeScreen);
ui.cameraSelect.addEventListener('change', () => selectCamera(ui.cameraSelect.value));
ui.menuInvite.addEventListener('click', copyInvite);
ui.optGrid.addEventListener('change', () => setGridView(ui.optGrid.checked));
ui.optNonvideo.addEventListener('change', () => setShowNonVideo(ui.optNonvideo.checked));
onDeviceChange(() => {
  if (ui.menuCamera.matches(':popover-open')) refreshCameraList();
  if (ui.menuMic.matches(':popover-open')) refreshMicMenu();
});
window.addEventListener('pagehide', () => {
  pageClosing = true;
  signaling.stop();
});
ui.joinCallBtn.addEventListener('click', () => {
  const id = state.chatChannel?.id;
  const server = id == null ? null : serversUi.serverOfChannel(id);
  const channel = server?.channels.find((c) => c.id === id);
  if (channel?.kind === 'voice') join(server, channel);
});

ui.menuLogout.addEventListener('click', signOut);
$('no-server-logout').addEventListener('click', signOut);
boot();
render();
