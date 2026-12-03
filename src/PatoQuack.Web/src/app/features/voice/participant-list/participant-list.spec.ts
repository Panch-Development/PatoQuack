import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RoomParticipant, StreamView } from '../data/voice-room.models';
import { VoiceRoomStore } from '../data/voice-room.store';
import { ParticipantList } from './participant-list';

const person = (id: string, name: string, extra: Partial<RoomParticipant> = {}): RoomParticipant => ({
  id, name, muted: false, speaking: false, connection: 'connected', audio: null, isLocal: false, ...extra,
});

describe('ParticipantList', () => {
  function setup() {
    const views = signal<StreamView[]>([{
      id: 'conn-b', name: 'Bia', camera: false, screen: true, key: 'stream:conn-b', local: false, participantId: 'b',
      watching: false, main: null, overlay: null,
    }]);
    const watched: string[] = [];
    const store = {
      participants: signal([person('local', 'Ana', { isLocal: true }), person('b', 'Bia', { muted: true }), person('c', 'Caio', { connection: 'failed' })]),
      streamViews: views,
      joinedAt: signal(Date.now() - 65_000),
      stageFocus: signal<string | null>(null),
      watchAndFocusAsync: async (id: string) => { watched.push(id); },
    };
    TestBed.configureTestingModule({ providers: [{ provide: VoiceRoomStore, useValue: store }] });
    const fixture = TestBed.createComponent(ParticipantList);
    return { fixture, el: fixture.nativeElement as HTMLElement, views, watched };
  }

  it('lista quem está na chamada com você, ao vivo, conexão e mutado', async () => {
    const { fixture, el } = setup();
    await fixture.whenStable();

    const rows = [...el.querySelectorAll('li.row')];
    expect(rows.map((r) => r.querySelector('.name')?.textContent)).toEqual(['Ana', 'Bia', 'Caio']);
    expect(rows[0].querySelector('.you')).not.toBeNull();
    expect(rows[1].querySelector('.live')?.textContent).toBe('AO VIVO');
    expect(rows[1].textContent).toContain('mutado');
    expect(rows[2].querySelector('.conn')?.textContent).toBe('falhou');
    // Só a linha de quem transmite abre cartão (e entra na ordem do Tab).
    expect(rows.map((r) => r.getAttribute('aria-haspopup'))).toEqual([null, 'dialog', null]);
    expect(rows[1].getAttribute('tabindex')).toBe('0');
    expect(el.querySelector('.timer')?.textContent).toBe('01:05');
  });

  it('clicar na linha de quem transmite fixa o cartão; Assistir pede para assistir e fecha; parar de transmitir fecha', async () => {
    const { fixture, el, views, watched } = setup();
    await fixture.whenStable();
    const bia = el.querySelector<HTMLElement>('li[data-id="b"]')!;

    bia.click();
    await fixture.whenStable();
    expect(bia.getAttribute('aria-expanded')).toBe('true');
    el.querySelector<HTMLButtonElement>('pq-stream-card button.action')!.click();
    await fixture.whenStable();
    expect(watched).toEqual(['conn-b']);
    expect(bia.getAttribute('aria-expanded')).toBe('false');

    bia.click();
    await fixture.whenStable();
    expect(el.querySelector('pq-stream-card')).not.toBeNull();
    views.set([]);
    await fixture.whenStable();
    expect(el.querySelector('pq-stream-card')).toBeNull();
  });

  it('Esc fecha o cartão aberto', async () => {
    const { fixture, el } = setup();
    await fixture.whenStable();
    el.querySelector<HTMLElement>('li[data-id="b"]')!.click();
    await fixture.whenStable();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await fixture.whenStable();
    expect(el.querySelector('pq-stream-card')).toBeNull();
  });
});
