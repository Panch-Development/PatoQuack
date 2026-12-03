using Microsoft.AspNetCore.SignalR;
using PatoQuack.Application.Chat;
using PatoQuack.Application.Voice;

namespace PatoQuack.Server.Voice;

/// <summary>
/// Tira uma conexão da chamada e/ou do chat avisando quem precisa saber. Fica fora do hub para a
/// API também poder tirar alguém: quem sai de um servidor é removido pelo SERVIDOR (não depende do
/// navegador obedecer).
/// </summary>
public sealed class VoicePresence(
    IVoiceSessionService voice,
    IChatService chat,
    IHubContext<VoiceHub, IVoiceClient> hub,
    ILogger<VoicePresence> logger)
{
    /// <summary>Sai da chamada (o chat aberto continua aberto).</summary>
    public async Task<LeaveResult?> LeaveAsync(string connectionId)
    {
        var left = await voice.LeaveAsync(connectionId);
        if (left is null)
        {
            return null;
        }

        var group = VoiceHub.GroupName(left.Participant.ChannelId);

        // As transmissões (se havia) terminam na mesma transação da saída; avisa antes do UserLeft.
        foreach (var kind in left.StoppedStreams)
        {
            await hub.Clients.Group(group).StreamStopped(connectionId, VoiceInput.StreamKindName(kind));
        }

        await hub.Groups.RemoveFromGroupAsync(connectionId, group);
        await hub.Clients.Group(group).UserLeft(connectionId);

        logger.LogInformation("{ConnectionId} ({Name}) saiu do canal {ChannelId}",
            connectionId, left.Participant.Name, left.Participant.ChannelId);
        return left;
    }

    /// <summary>Fecha o chat que a conexão lia (se havia).</summary>
    public async Task CloseChatAsync(string connectionId)
    {
        if (chat.Close(connectionId) is { } closed)
        {
            await hub.Groups.RemoveFromGroupAsync(connectionId, VoiceHub.ChatGroupName(closed.ChannelId));
        }
    }

    /// <summary>A conexão caiu: sai da chamada e do chat, e os contadores dela são esquecidos.</summary>
    public async Task DisconnectAsync(string connectionId)
    {
        await LeaveAsync(connectionId);
        chat.Forget(connectionId);
    }

    /// <summary>
    /// Tira o usuário da chamada e do chat dos canais do servidor (ex.: saiu dele). Cada conexão
    /// afetada recebe um Kicked só, dizendo do que saiu: uma aba pode estar na chamada de um servidor
    /// e lendo o chat de outro, e só o que é DESTE servidor é desfeito.
    /// </summary>
    /// <param name="callConnectionIds">Conexões do usuário em chamadas deste servidor.</param>
    public async Task KickFromServerAsync(Guid userId, Guid serverId, IEnumerable<string> callConnectionIds, string reason)
    {
        var calls = callConnectionIds.ToHashSet();
        var chats = chat.ListConnections(userId, serverId).ToHashSet();
        foreach (var connectionId in calls.Union(chats))
        {
            var fromCall = calls.Contains(connectionId);
            var fromChat = chats.Contains(connectionId);
            await hub.Clients.Client(connectionId).Kicked(reason, fromCall, fromChat);
            if (fromCall)
            {
                await LeaveAsync(connectionId);
            }

            if (fromChat)
            {
                await CloseChatAsync(connectionId);
            }
        }
    }

    /// <summary>
    /// Canais apagados (ou o servidor deles): quem estava na chamada ou lia o chat recebe
    /// ChannelDeleted. A presença na chamada já foi apagada no banco; aqui fecha os chats.
    /// Quem estava nas duas coisas recebe o aviso duas vezes (o cliente trata como uma).
    /// </summary>
    public async Task ChannelsDeletedAsync(IReadOnlyCollection<Guid> channelIds)
    {
        foreach (var id in channelIds)
        {
            await hub.Clients.Groups([VoiceHub.GroupName(id), VoiceHub.ChatGroupName(id)]).ChannelDeleted(id.ToString());
        }

        foreach (var closed in chat.CloseChannels(channelIds))
        {
            await hub.Groups.RemoveFromGroupAsync(closed.ConnectionId, VoiceHub.ChatGroupName(closed.ChannelId));
        }
    }
}
