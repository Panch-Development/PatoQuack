import { StreamKind } from '../media/quality';

// Contratos do VoiceHub (espelham os DTOs de PatoQuack.Server/Voice/VoiceContracts.cs).

export interface ParticipantDto {
  connectionId: string;
  name: string;
  muted: boolean;
  /** Transmitindo a câmera. */
  camera: boolean;
  /** Transmitindo a tela. */
  screen: boolean;
}

export interface JoinChannelResultDto {
  participants: ParticipantDto[];
}

export interface ChatMessageDto {
  id: number;
  authorName: string;
  text: string;
  sentAt: string;
  /** Só nas mensagens ao vivo (no histórico vem null). */
  authorConnectionId: string | null;
}

export interface ChatHistoryDto {
  messages: ChatMessageDto[];
  hasMore: boolean;
}

export interface SessionDescriptionDto {
  type: RTCSdpType;
  sdp: string;
}

/** Eventos da chamada que o servidor manda para o cliente (IVoiceClient no C#). */
export interface VoiceClientHandlers {
  userJoined(connectionId: string, name: string): void;
  userLeft(connectionId: string): void;
  userMuted(connectionId: string, muted: boolean): void;
  streamStarted(connectionId: string, name: string, kind: StreamKind): void;
  streamStopped(connectionId: string, kind: StreamKind): void;
  channelDeleted(channelId: string): void;
  /** Só para quem transmite: alguém começou/parou de assistir (câmera e tela juntas). */
  viewerChanged(viewerConnectionId: string, watching: boolean): void;
  /** O servidor nos tirou da chamada e/ou do chat de um servidor (ex.: saímos dele). */
  kicked(reason: string, call: boolean, chat: boolean): void;
  receiveOffer(fromConnectionId: string, offer: RTCSessionDescriptionInit): void;
  receiveAnswer(fromConnectionId: string, answer: RTCSessionDescriptionInit): void;
  receiveIceCandidate(fromConnectionId: string, candidate: RTCIceCandidateInit): void;
}

/**
 * Eventos do chat (IVoiceClient no C#). O chat é separado da chamada: chegam para quem abriu o
 * chat de um canal, esteja na chamada ou não.
 */
export interface ChatClientHandlers {
  chatMessage(message: ChatMessageDto): void;
  /** Vem com o nome: quem só abriu o chat não conhece os participantes da chamada. */
  userTyping(connectionId: string, name: string): void;
  /** O canal foi apagado: o servidor já fechou o chat dele. */
  channelDeleted(channelId: string): void;
  /** O servidor nos tirou de um servidor: se `chat`, o chat que líamos (dele) já foi fechado. */
  kicked(reason: string, call: boolean, chat: boolean): void;
}

/** O que a sessão WebRTC precisa da sinalização (permite trocar/mocar o transporte). */
export interface SignalingChannel {
  sendOffer(targetId: string, offer: RTCSessionDescriptionInit): Promise<void>;
  sendAnswer(targetId: string, answer: RTCSessionDescriptionInit): Promise<void>;
  sendIceCandidate(targetId: string, candidate: RTCIceCandidateInit): Promise<void>;
}
