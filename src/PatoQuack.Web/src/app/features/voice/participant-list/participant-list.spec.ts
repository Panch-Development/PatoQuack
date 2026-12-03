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
    const view = (id: string, name: string): StreamView => ({
      id: `conn-${id}`, name, camera: false, screen: true, key: `stream:conn-${id}`, local: false, participantId: id,
      watching: false, main: null, overlay: null,
    });
    const views = signal<StreamView[]>([view('b', 'Bia')]);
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
    return { fixture, el: fixture.nativeElement as HTMLElement, views, watched, view };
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

  it('cartão fixado por clique não troca nem fecha quando o mouse passa em outra linha', async () => {
    const { fixture, el, views, view } = setup();
    views.set([view('b', 'Bia'), view('c', 'Caio')]);
    await fixture.whenStable();
    const mouse = (type: string) => Object.assign(new Event(type), { pointerType: 'mouse' });

    el.querySelector<HTMLElement>('li[data-id="b"]')!.click();
    await fixture.whenStable();
    const caio = el.querySelector<HTMLElement>('li[data-id="c"]')!;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    caio.dispatchEvent(mouse('pointerenter'));
    await wait(450); // parado em cima mais que a espera de abrir (350 ms)
    await fixture.whenStable();
    expect(el.querySelector('pq-stream-card .name')?.textContent).toBe('Bia');

    caio.dispatchEvent(mouse('pointerleave'));
    await wait(300); // mais que a espera de fechar (200 ms)
    await fixture.whenStable();
    expect(el.querySelector('pq-stream-card .name')?.textContent).toBe('Bia');
  });
});
