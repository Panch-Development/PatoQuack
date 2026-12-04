import { TestBed } from '@angular/core/testing';
import { computed, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { AuthStore } from '../../core/auth/auth.store';
import { VoiceRoomStore } from '../../features/voice/data/voice-room.store';
import { UserPanel } from './user-panel';

describe('UserPanel', () => {
  async function render() {
    const phase = signal<'idle' | 'joining' | 'in-room'>('idle');
    const voice = {
      phase, inRoom: computed(() => phase() === 'in-room'),
      channel: signal<{ id: string; name: string; serverId?: string; serverName?: string } | null>(null),
      muted: signal(false), deafened: signal(false),
      toggleMuteAsync: vi.fn(), setDeafenedAsync: vi.fn(), leaveAsync: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [UserPanel],
      providers: [
        provideRouter([]),
        { provide: AuthStore, useValue: { user: signal({ id: 'u1', name: 'Ana', username: 'ana', email: 'a@b.c' }) } },
        { provide: VoiceRoomStore, useValue: voice },
      ],
    });
    const fixture = TestBed.createComponent(UserPanel);
    await fixture.whenStable();
    return { fixture, voice, element: fixture.nativeElement as HTMLElement };
  }
  const byLabel = (el: HTMLElement, label: string) =>
    [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith(label)) as HTMLButtonElement;

  it('fora da chamada mostra a conta com microfone e áudio desabilitados', async () => {
    const { element } = await render();

    expect(element.querySelector('.name')?.textContent).toBe('Ana');
    expect(element.querySelector('.username')?.textContent).toBe('@ana');
    expect(element.querySelector('.call')).toBeNull();
    expect(byLabel(element, 'Microfone').disabled).toBe(true);
    expect(byLabel(element, 'Áudio').disabled).toBe(true);
  });

  it('na chamada mostra canal / servidor e liga os controles', async () => {
    const { element, voice, fixture } = await render();
    voice.channel.set({ id: 'c1', name: 'geral', serverId: 's1', serverName: 'Amigos' });
    voice.phase.set('in-room');
    await fixture.whenStable();

    expect(element.querySelector('.state')?.textContent).toBe('Voz conectada');
    const where = element.querySelector('a.where')!;
    expect(where.textContent).toBe('geral / Amigos');
    expect(where.getAttribute('href')).toBe('/s/s1/c/c1');

    byLabel(element, 'Silenciar microfone').click();
    byLabel(element, 'Desativar áudio').click();
    byLabel(element, 'Sair da chamada').click();
    expect(voice.toggleMuteAsync).toHaveBeenCalled();
    expect(voice.setDeafenedAsync).toHaveBeenCalledWith(true);
    expect(voice.leaveAsync).toHaveBeenCalled();
  });

  it('o menu da conta emite logout', async () => {
    const { element, fixture } = await render();
    const logout = vi.fn();
    fixture.componentInstance.logout.subscribe(logout);

    byLabel(element, 'Opções da conta').click();
    await fixture.whenStable();
    [...element.querySelectorAll('button')].find((b) => b.textContent?.includes('Sair da conta'))!.click();
    expect(logout).toHaveBeenCalled();
  });
});
