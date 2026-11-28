using Microsoft.AspNetCore.Authorization;
using System.Security.Claims;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PatoQuack.Server.Data;
using PatoQuack.Server.Chat;
using PatoQuack.Server.Rooms;

namespace PatoQuack.Server.Voice;

/// <summary>
/// Hub de sinalização. Não transporta áudio: só repassa offer, answer e ICE candidates
/// entre clientes da mesma sala, e avisa quem entrou, saiu ou mutou.
///
/// Exige login (cookie do Identity): o nome exibido vem da conta, não do cliente. Sala = canal de
/// voz de um servidor; entrar, ler e enviar no chat exigem ser membro do servidor.
///
/// Protocolo (malha P2P):
///   1. Cliente chama JoinRoom e recebe a lista de quem já estava na sala.
///   2. Quem ENTROU manda uma offer para cada um da lista. Quem já estava só responde.
///   3. ICE candidates são trocados nos dois sentidos até a conexão fechar.
///
/// Transmissão de vídeo: qualquer pessoa pode transmitir câmera e/ou tela ao mesmo tempo
/// (StartStream/StopStream com o tipo). O vídeo vai pelas mesmas peer connections (dois
/// transceivers de vídeo criados vazios: câmera e tela); o hub só guarda e avisa quem transmite o
/// quê. Quem quer ver chama WatchStream(quem, assistindo): o hub repassa só para essa pessoa
/// (ViewerChanged), que envia câmera e tela apenas para quem está assistindo.
///
/// Chat de texto, separado da chamada: OpenChat escolhe o canal cujo chat a conexão lê (não precisa
/// estar na voz dele); SendChatMessage guarda (IChatStore) e repassa a quem está com esse chat
/// aberto; GetChatHistory devolve páginas do histórico; Typing avisa os outros que alguém digita.
/// </summary>
[Authorize]
public sealed class VoiceHub(
    IRoomRegistry registry,
    IOptions<VoiceOptions> options,
    AppDbContext db,
    VoicePresence presence,
    ChatPresence chats,
    IChatStore chatStore,
    ChatRateLimiter chatLimiter,
    IOptions<ChatOptions> chatOptions,
    TimeProvider time,
    ILogger<VoiceHub> logger) : Hub<IVoiceClient>
{
    public const string Path = "/hubs/voice";

    private static string GroupName(string room) => VoicePresence.GroupName(room);

    private string UserId => Context.User?.FindFirstValue(ClaimTypes.NameIdentifier)
                             ?? throw new HubException("Sessão inválida. Entre de novo.");

    /// <summary>O canal de voz existe e você é membro do servidor dele?</summary>
    private Task<bool> CanUseVoiceChannelAsync(int channelId) =>
        db.Channels.AnyAsync(c => c.Id == channelId && c.Kind == ChannelKind.Voice
                                  && c.Server!.Members.Any(m => m.UserId == UserId));

    public async Task<JoinRoomResultDto> JoinRoom(int channelId)
    {
        if (!await CanUseVoiceChannelAsync(channelId))
        {
            throw new HubException("Canal não encontrado, ou você não é membro deste servidor.");
        }

        var normalizedRoom = channelId.ToString(System.Globalization.CultureInfo.InvariantCulture);
        var normalizedName = Context.User?.FindFirst(PatoQuack.Server.Auth.AppClaims.DisplayName)?.Value
                             ?? throw new HubException("Sessão inválida. Entre de novo.");
        var self = new Participant(Context.ConnectionId, normalizedName, normalizedRoom, UserId: UserId);

        if (await registry.GetAsync(Context.ConnectionId) is not null)
        {
            throw new HubException("Você já está em uma sala. Saia antes de entrar em outra.");
        }

        // Entra no grupo ANTES de aparecer no registro. Assim, qualquer pessoa que entrar
        // depois (e portanto nos vê na lista dela) já nos encontra no grupo quando mandar
        // UserJoined. Na ordem inversa, duas entradas simultâneas podiam perder esse aviso.
        await Groups.AddToGroupAsync(Context.ConnectionId, GroupName(normalizedRoom));

        var result = await registry.TryJoinAsync(self, options.Value.MaxParticipantsPerRoom);
        if (result.Status != JoinStatus.Joined)
        {
            await Groups.RemoveFromGroupAsync(Context.ConnectionId, GroupName(normalizedRoom));
            throw new HubException(result.Status == JoinStatus.RoomFull
                ? $"A sala está cheia (máximo de {options.Value.MaxParticipantsPerRoom} pessoas)."
                : "Você já está em uma sala. Saia antes de entrar em outra.");
        }

        await Clients.OthersInGroup(GroupName(normalizedRoom)).UserJoined(Context.ConnectionId, normalizedName);

        logger.LogInformation("{ConnectionId} ({Name}) entrou na sala {Room} ({Count} pessoas)",
            Context.ConnectionId, normalizedName, normalizedRoom, result.ExistingParticipants.Count + 1);

        var participants = result.ExistingParticipants
            .Select(p => new ParticipantDto(p.ConnectionId, p.Name, p.Muted, p.Camera, p.Screen))
            .ToList();
        return new JoinRoomResultDto(participants);
    }

    public Task LeaveRoom() => presence.LeaveAsync(Context.ConnectionId);

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        await presence.LeaveAsync(Context.ConnectionId);
        await presence.CloseChatAsync(Context.ConnectionId);
        chatLimiter.Forget(Context.ConnectionId);
        await base.OnDisconnectedAsync(exception);
    }

    public async Task SendOffer(string targetConnectionId, SessionDescriptionDto offer)
    {
        VoiceInput.ValidateDescription(offer, "offer");
        await EnsureSameRoomAsync(targetConnectionId);
        await Clients.Client(targetConnectionId).ReceiveOffer(Context.ConnectionId, offer);
    }

    public async Task SendAnswer(string targetConnectionId, SessionDescriptionDto answer)
    {
        VoiceInput.ValidateDescription(answer, "answer");
        await EnsureSameRoomAsync(targetConnectionId);
        await Clients.Client(targetConnectionId).ReceiveAnswer(Context.ConnectionId, answer);
    }

    public async Task SendIceCandidate(string targetConnectionId, IceCandidateDto candidate)
    {
        VoiceInput.ValidateCandidate(candidate);
        await EnsureSameRoomAsync(targetConnectionId);
        await Clients.Client(targetConnectionId).ReceiveIceCandidate(Context.ConnectionId, candidate);
    }

    public async Task SetMuted(bool muted)
    {
        var self = await registry.SetMutedAsync(Context.ConnectionId, muted)
                   ?? throw new HubException("Você não está em nenhuma sala.");

        await Clients.OthersInGroup(GroupName(self.Room)).UserMuted(Context.ConnectionId, muted);
    }

    /// <summary>Começa a transmitir "camera" ou "screen" (as duas podem ficar ligadas juntas).</summary>
    public async Task StartStream(string kind)
    {
        var streamKind = StreamKinds.Parse(kind);
        var change = await registry.SetStreamAsync(Context.ConnectionId, streamKind, true)
                     ?? throw new HubException("Você não está em nenhuma sala.");
        if (!change.Changed)
        {
            return; // já estava transmitindo isso
        }

        var self = change.Participant;
        await Clients.Group(GroupName(self.Room)).StreamStarted(Context.ConnectionId, self.Name, StreamKinds.Name(streamKind));
        logger.LogInformation("{ConnectionId} ({Name}) começou a transmitir {Kind} na sala {Room}",
            Context.ConnectionId, self.Name, StreamKinds.Name(streamKind), self.Room);
    }

    public Task StopStream(string kind) => presence.StopStreamAsync(Context.ConnectionId, StreamKinds.Parse(kind));

    /// <summary>
    /// Avisa <paramref name="streamerConnectionId"/> (da sua sala) que você começou ou parou de
    /// assistir. Se a pessoa não transmite mais nada (acabou no caminho) ou é você, não faz nada.
    /// </summary>
    public async Task WatchStream(string streamerConnectionId, bool watching)
    {
        var self = await registry.GetAsync(Context.ConnectionId)
                   ?? throw new HubException("Você não está em nenhuma sala.");
        if (string.IsNullOrEmpty(streamerConnectionId) || streamerConnectionId == Context.ConnectionId)
        {
            return;
        }

        var streamer = await registry.GetAsync(streamerConnectionId);
        if (streamer is null || streamer.Room != self.Room || !streamer.Streaming)
        {
            return;
        }

        await Clients.Client(streamer.ConnectionId).ViewerChanged(Context.ConnectionId, watching);
    }

    // ---- chat de texto ----------------------------------------------------

    /// <summary>O canal existe e você é membro do servidor dele? (qualquer tipo de canal)</summary>
    private Task<bool> CanUseChannelAsync(int channelId) =>
        db.Channels.AnyAsync(c => c.Id == channelId && c.Server!.Members.Any(m => m.UserId == UserId));

    private string DisplayName => Context.User?.FindFirst(PatoQuack.Server.Auth.AppClaims.DisplayName)?.Value
                                  ?? throw new HubException("Sessão inválida. Entre de novo.");

    /// <summary>
    /// Passa a ler o chat do canal (sai do chat anterior). Não exige estar na chamada.
    /// Assina ANTES de conferir no banco: se a pessoa for tirada do servidor no meio, ou o despejo
    /// já a encontra assinada, ou a conferência já vê que ela não é mais membro.
    /// </summary>
    public async Task OpenChat(int channelId)
    {
        var channel = channelId.ToString(System.Globalization.CultureInfo.InvariantCulture);
        var previous = chats.Set(Context.ConnectionId, channel, UserId);
        if (previous is not null)
        {
            await Groups.RemoveFromGroupAsync(Context.ConnectionId, ChatPresence.GroupName(previous));
        }

        await Groups.AddToGroupAsync(Context.ConnectionId, ChatPresence.GroupName(channel));
        if (!await CanUseChannelAsync(channelId))
        {
            if (chats.RemoveIf(Context.ConnectionId, channel))
            {
                await Groups.RemoveFromGroupAsync(Context.ConnectionId, ChatPresence.GroupName(channel));
            }

            throw new HubException("Canal não encontrado, ou você não é membro deste servidor.");
        }
    }

    public Task CloseChat() => presence.CloseChatAsync(Context.ConnectionId);

    /// <summary>O chat aberto, conferindo de novo no banco que você ainda é membro do servidor.</summary>
    private async Task<(string Channel, int ChannelId)> RequireChatAccessAsync()
    {
        var channel = chats.GetChannel(Context.ConnectionId)
                      ?? throw new HubException("Abra o chat de um canal primeiro.");
        var channelId = int.Parse(channel, System.Globalization.CultureInfo.InvariantCulture);
        if (!await CanUseChannelAsync(channelId))
        {
            throw new HubException("Você não é mais membro deste servidor.");
        }

        return (channel, channelId);
    }

    public async Task<ChatMessageDto> SendChatMessage(string text)
    {
        var (channel, channelId) = await RequireChatAccessAsync();
        var normalized = ChatInput.NormalizeText(text, chatOptions.Value.MaxMessageLength);
        if (!chatLimiter.TryAcquireMessage(Context.ConnectionId))
        {
            throw new HubException("Você está enviando mensagens rápido demais. Espere alguns segundos.");
        }

        var stored = await chatStore.AddAsync(channelId, DisplayName, normalized, time.GetUtcNow());
        var message = ChatMessageDto.From(stored, Context.ConnectionId);
        await Clients.Group(ChatPresence.GroupName(channel)).ChatMessage(message);
        return message;
    }

    /// <summary>Uma página do histórico do chat aberto: as mais recentes antes de <paramref name="beforeId"/>.</summary>
    public async Task<ChatHistoryDto> GetChatHistory(long? beforeId)
    {
        var (_, channelId) = await RequireChatAccessAsync();
        var pageSize = chatOptions.Value.HistoryPageSize;
        // Pede uma a mais só para saber se ainda há mensagens antigas.
        var page = await chatStore.GetRecentAsync(channelId, pageSize + 1, beforeId);
        var hasMore = page.Count > pageSize;
        var messages = (hasMore ? page.Skip(1) : page).Select(m => ChatMessageDto.From(m)).ToList();
        return new ChatHistoryDto(messages, hasMore);
    }

    /// <summary>Avisa quem está com o mesmo chat aberto (vai com o nome: nem todos estão na chamada).</summary>
    public async Task Typing()
    {
        var channel = chats.GetChannel(Context.ConnectionId);
        if (channel is null || !chatLimiter.TryAcquireTyping(Context.ConnectionId))
        {
            return;
        }

        await Clients.OthersInGroup(ChatPresence.GroupName(channel)).UserTyping(Context.ConnectionId, DisplayName);
    }

    /// <summary>
    /// Só permite sinalização entre conexões da mesma sala. Sem isso, qualquer cliente que
    /// descobrisse um connectionId poderia mandar offers para conexões de outras salas.
    /// </summary>
    private async Task EnsureSameRoomAsync(string targetConnectionId)
    {
        if (string.IsNullOrEmpty(targetConnectionId) || targetConnectionId == Context.ConnectionId)
        {
            throw new HubException("Destino inválido.");
        }

        var self = await registry.GetAsync(Context.ConnectionId)
                   ?? throw new HubException("Você não está em nenhuma sala.");
        var target = await registry.GetAsync(targetConnectionId);

        if (target is null || target.Room != self.Room)
        {
            throw new HubException("O destino não está na sua sala.");
        }
    }
}
