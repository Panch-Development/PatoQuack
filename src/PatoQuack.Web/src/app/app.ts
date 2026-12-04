import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { AuthStore } from './core/auth/auth.store';
import { VoiceRoomStore } from './features/voice/data/voice-room.store';
import { ServerRail } from './layout/server-rail/server-rail';
import { UserPanel } from './layout/user-panel/user-panel';
import { Badge } from './shared/ui';

@Component({
  selector: 'pq-root',
  imports: [Badge, RouterLink, RouterOutlet, ServerRail, UserPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly auth = inject(AuthStore);
  private readonly voice = inject(VoiceRoomStore);
  private readonly router = inject(Router);

  protected async logoutAsync(): Promise<void> {
    if (this.voice.inRoom()) await this.voice.leaveAsync();
    await this.auth.logoutAsync();
    await this.router.navigate(['/entrar']);
  }
}
