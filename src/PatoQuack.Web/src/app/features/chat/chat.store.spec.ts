import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { VoiceSignalingService } from '../../core/signaling/voice-signaling.service';
import { VoiceRoomStore } from '../voice/data/voice-room.store';
import { ChatStore } from './chat.store';

describe('ChatStore', () => {
  it('depois de uma falha ao abrir, tentar de novo o mesmo canal abre o chat', async () => {
    let connectCalls = 0;
    let openCalls = 0;
    const signaling = {
      setChatHandlers: () => {}, onRestored: () => {},
      ensureConnectedAsync: async () => { connectCalls++; if (connectCalls === 1) throw new Error('servidor fora'); },
      openChatAsync: async () => { openCalls++; },
      getChatHistoryAsync: async () => ({ messages: [], hasMore: false }),
      closeChatAsync: async () => {},
    };
    const voice = { inRoom: signal(false), channel: signal(null), events: { subscribe: () => ({ unsubscribe() {} }) } };
    TestBed.configureTestingModule({ providers: [
      { provide: VoiceSignalingService, useValue: signaling }, { provide: VoiceRoomStore, useValue: voice },
    ] });
    const chat = TestBed.inject(ChatStore);
    const geral = { id: 'g', name: 'geral' };

    await chat.openAsync(geral);
    expect(chat.ready()).toBe(false);
    expect(chat.error()).toContain('servidor fora');

    await chat.openAsync(geral);
    expect(connectCalls).toBe(2);
    expect(openCalls).toBe(1);
    expect(chat.ready()).toBe(true);
    expect(chat.error()).toBeNull();

    // Já aberto: abrir de novo não faz nada.
    await chat.openAsync(geral);
    expect(openCalls).toBe(1);
  });
});
