import type { StreamKind } from '../../../core/media/quality';
import { StatusLevel } from '../../../shared/ui';

/** Estado da conexão WebRTC com o participante, mais "local" (você) e "waiting". */
export type PeerConnectionState = RTCPeerConnectionState | 'local' | 'waiting';

export interface RoomParticipant {
  id: string;
  name: string;
  muted: boolean;
  speaking: boolean;
  connection: PeerConnectionState;
  /** Áudio recebido (participantes remotos). */
  audio: MediaStream | null;
  isLocal: boolean;
}

/** Quem transmite no canal e o quê (câmera e/ou tela). `id` é o connectionId (o nosso também). */
export interface Streamer {
  id: string;
  name: string;
  camera: boolean;
  screen: boolean;
}

/** O que o palco mostra de cada transmissor: um bloco só, com a tela e a câmera por cima. */
export interface StreamView extends Streamer {
  /** Chave do bloco no palco. */
  key: string;
  /** Somos nós transmitindo. */
  local: boolean;
  /** Id na lista de participantes ("local" quando somos nós). */
  participantId: string;
  /** Estamos recebendo o vídeo (sempre, quando é a nossa transmissão). */
  watching: boolean;
  /** Vídeo principal: a tela, ou a câmera quando só ela está no ar. Null sem assistir. */
  main: MediaStream | null;
  /** Câmera por cima da tela (só quando os dois estão no ar). */
  overlay: MediaStream | null;
}

export type { StreamKind };

export interface StatusEntry {
  id: number;
  at: Date;
  message: string;
  level: StatusLevel;
}

export type VoicePhase = 'idle' | 'joining' | 'in-room';

/** Canal de voz em que a pessoa está (ou vai entrar). */
export interface ChannelRef {
  id: string;
  name: string;
  /** Servidor do canal (para o painel "Voz conectada" e a barra de servidores). */
  serverId?: string;
  serverName?: string;
}

/** Eventos da chamada para quem não é a tela de voz (ex.: o chat mostra "Ana entrou"). */
export type VoiceEvent =
  | { type: 'joined'; id: string; name: string }
  | { type: 'left'; id: string; name: string }
  | { type: 'stream-started'; id: string; name: string; kind: StreamKind; self: boolean }
  | { type: 'stream-stopped'; id: string; name: string; kind: StreamKind; self: boolean };

/** Pedido de prévia antes de transmitir: a janela de prévia mostra e devolve a mídia (ou null). */
export interface PreviewRequest {
  kind: StreamKind;
  media: MediaStream;
}
