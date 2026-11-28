using Microsoft.AspNetCore.SignalR;
using PatoQuack.Server.Chat;
using PatoQuack.Server.Rooms;

namespace PatoQuack.Server.Voice;

/// <summary>
/// Sair da sala (e parar a transmissão) avisando a sala, e fechar o chat aberto. Fica fora do hub
/// para que as rotas da API também possam tirar alguém: quem sai de um servidor, ou quando o
/// servidor é apagado, é removido da chamada E do chat pelo SERVIDOR (não depende do navegador
/// obedecer).
/// </summary>
public sealed class VoicePresence(
    IRoomRegistry registry,
    ChatPresence chats,
    IHubContext<VoiceHub, IVoiceClient> hub,
    ILogger<VoicePresence> logger)
{
    public static string GroupName(string room) => $"room:{room}";

    public async Task StopStreamAsync(string connectionId)
    {
        var stopped = await registry.StopStreamAsync(connectionId);
        if (stopped is null)
        {
            return;
        }

        await hub.Clients.Group(GroupName(stopped.Room)).StreamStopped(connectionId);
        logger.LogInformation("{ConnectionId} ({Name}) parou de transmitir na sala {Room}", connectionId, stopped.Name, stopped.Room);
    }

    public async Task LeaveAsync(string connectionId)
    {
        // Encerra a transmissão antes de sair, para a sala receber StreamStopped.
        // (RemoveAsync também limpa o transmissor, caso um StartStream chegue no meio.)
        await StopStreamAsync(connectionId);

        var removed = await registry.RemoveAsync(connectionId);
        if (removed is null)
        {
            return;
        }

        await hub.Groups.RemoveFromGroupAsync(connectionId, GroupName(removed.Room));
        await hub.Clients.Group(GroupName(removed.Room)).UserLeft(connectionId);
        logger.LogInformation("{ConnectionId} ({Name}) saiu da sala {Room}", connectionId, removed.Name, removed.Room);
    }

    /// <summary>Fecha o chat que a conexão estava lendo (se algum).</summary>
    public async Task CloseChatAsync(string connectionId)
    {
        if (chats.Remove(connectionId) is { } channel)
        {
            await hub.Groups.RemoveFromGroupAsync(connectionId, ChatPresence.GroupName(channel));
        }
    }

    /// <summary>Tira a conta da chamada e do chat dos canais indicados (ex.: ela saiu do servidor).</summary>
    public async Task EvictUserAsync(string userId, IReadOnlyCollection<string> rooms, string reason)
    {
        var inCall = (await registry.GetByUserAsync(userId)).Where(p => rooms.Contains(p.Room)).Select(p => p.ConnectionId);
        var reading = chats.InChannels(rooms, userId).Select(s => s.ConnectionId);
        await KickAsync(inCall.Concat(reading).Distinct().ToList(), rooms, reason);
    }

    /// <summary>Tira todo mundo da chamada e do chat dos canais (ex.: o servidor foi apagado).</summary>
    public async Task EvictRoomsAsync(IEnumerable<string> rooms, string reason)
    {
        var list = rooms.ToList();
        var connections = new List<string>();
        foreach (var room in list)
        {
            connections.AddRange((await registry.GetParticipantsAsync(room)).Select(p => p.ConnectionId));
        }

        connections.AddRange(chats.InChannels(list).Select(s => s.ConnectionId));
        await KickAsync(connections.Distinct().ToList(), list, reason);
    }

    /// <summary>Um aviso por conexão; depois sai da chamada e do chat que forem desses canais.</summary>
    private async Task KickAsync(IReadOnlyList<string> connections, IReadOnlyCollection<string> rooms, string reason)
    {
        foreach (var connectionId in connections)
        {
            await hub.Clients.Client(connectionId).Kicked(reason);
            if (await registry.GetAsync(connectionId) is { } p && rooms.Contains(p.Room))
            {
                await LeaveAsync(connectionId);
            }

            if (chats.GetChannel(connectionId) is { } channel && rooms.Contains(channel) && chats.RemoveIf(connectionId, channel))
            {
                await hub.Groups.RemoveFromGroupAsync(connectionId, ChatPresence.GroupName(channel));
            }
        }
    }
}
