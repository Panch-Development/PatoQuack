import { TestBed } from '@angular/core/testing';
import { computed, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { ServerListStore } from '../../features/servers/data/server-list.store';
import { VoiceRoomStore } from '../../features/voice/data/voice-room.store';
import { ServerRail, serverInitials } from './server-rail';

describe('serverInitials', () => {
  it('usa a inicial de até duas palavras', () => {
    expect(serverInitials('Amigos do Pato')).toBe('AD');
    expect(serverInitials('  geral ')).toBe('G');
    expect(serverInitials('   ')).toBe('?');
  });
});

describe('ServerRail', () => {
  it('lista os servidores e marca o da chamada', async () => {
    const channel = signal<{ id: string; name: string; serverId?: string } | null>({ id: 'c1', name: 'geral', serverId: 's2' });
    const phase = signal('in-room');
    TestBed.configureTestingModule({
      imports: [ServerRail],
      providers: [
        provideRouter([]),
        { provide: ServerListStore, useValue: { servers: signal([
          { id: 's1', name: 'Amigos do Pato', isOwner: true },
          { id: 's2', name: 'Trabalho', isOwner: false },
        ]) } },
        { provide: VoiceRoomStore, useValue: { channel, inRoom: computed(() => phase() === 'in-room') } },
      ],
    });
    const fixture = TestBed.createComponent(ServerRail);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;

    const links = [...element.querySelectorAll('ul a')];
    expect(links.map((a) => a.textContent?.trim())).toEqual(['AD', 'T']);
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/s/s1', '/s/s2']);
    expect(links[1]!.getAttribute('aria-label')).toBe('Trabalho (chamada ativa)');
    expect(element.querySelectorAll('.voice').length).toBe(1);

    phase.set('idle');
    await fixture.whenStable();
    expect(element.querySelectorAll('.voice').length).toBe(0);
  });
});
