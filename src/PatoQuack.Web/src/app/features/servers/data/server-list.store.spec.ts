import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthStore } from '../../../core/auth/auth.store';
import { ServerListStore } from './server-list.store';

describe('ServerListStore', () => {
  function setup() {
    const user = signal<{ id: string } | null>(null);
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: AuthStore, useValue: { user } }],
    });
    return { store: TestBed.inject(ServerListStore), http: TestBed.inject(HttpTestingController), user };
  }
  const flushEffects = () => TestBed.tick();

  it('carrega ao entrar na conta e esvazia ao sair', async () => {
    const { store, http, user } = setup();
    flushEffects();
    http.expectNone('/api/servers');

    user.set({ id: 'u1' });
    flushEffects();
    http.expectOne('/api/servers').flush([{ id: 's1', name: 'A', isOwner: true }]);
    await Promise.resolve();
    expect(store.servers()?.map((s) => s.id)).toEqual(['s1']);

    user.set(null);
    flushEffects();
    expect(store.servers()).toBeNull();
  });

  it('descarta a resposta de uma carga mais antiga', async () => {
    const { store, http } = setup();
    flushEffects();
    void store.refreshAsync();
    void store.refreshAsync();
    const [older, newer] = http.match('/api/servers');
    newer!.flush([{ id: 'novo', name: 'N', isOwner: false }]);
    await Promise.resolve();
    older!.flush([{ id: 'velho', name: 'V', isOwner: false }]);
    await Promise.resolve();
    expect(store.servers()?.map((s) => s.id)).toEqual(['novo']);
  });
});
