using System.Collections.Concurrent;

namespace PatoQuack.Application.Chat;

/// <summary>Qual chat uma conexão está lendo, e de quem ela é.</summary>
/// <param name="UserName">Nome exibido no momento da abertura (vai no "digitando").</param>
public sealed record ChatSubscription(string ConnectionId, Guid UserId, string UserName, Guid ServerId, Guid ChannelId);

/// <summary>
/// Chat aberto por conexão (no máximo um). É separado da chamada: dá para ler e mandar mensagens
/// num canal sem estar na voz dele, e quem está na chamada de um canal pode ler o chat de outro.
/// Em memória, como os grupos do SignalR e o <see cref="ChatRateLimiter"/>: vale para uma
/// instância do servidor.
/// </summary>
public sealed class ChatSubscriptions
{
    private readonly ConcurrentDictionary<string, ChatSubscription> _byConnection = new();

    public ChatSubscription? Get(string connectionId) =>
        _byConnection.TryGetValue(connectionId, out var subscription) ? subscription : null;

    /// <summary>Passa a ler o chat da assinatura. Devolve a anterior (ou null).</summary>
    public ChatSubscription? Set(ChatSubscription subscription)
    {
        ChatSubscription? previous = null;
        _byConnection.AddOrUpdate(
            subscription.ConnectionId,
            _ => subscription,
            (_, old) =>
            {
                previous = old;
                return subscription;
            });
        return previous;
    }

    /// <summary>Para de ler. Devolve a assinatura que estava aberta (ou null).</summary>
    public ChatSubscription? Remove(string connectionId) =>
        _byConnection.TryRemove(connectionId, out var subscription) ? subscription : null;

    /// <summary>Remove só se a conexão ainda estiver lendo esse canal (não desfaz uma troca recente).</summary>
    public bool RemoveIf(string connectionId, Guid channelId) =>
        _byConnection.TryGetValue(connectionId, out var subscription)
        && subscription.ChannelId == channelId
        && _byConnection.TryRemove(new KeyValuePair<string, ChatSubscription>(connectionId, subscription));

    /// <summary>Conexões do usuário com o chat de algum canal do servidor aberto.</summary>
    public IReadOnlyList<string> ListConnections(Guid userId, Guid serverId) =>
        _byConnection.Values
            .Where(s => s.UserId == userId && s.ServerId == serverId)
            .Select(s => s.ConnectionId)
            .ToList();

    /// <summary>Tira todas as assinaturas destes canais (apagados). Devolve as removidas.</summary>
    public IReadOnlyList<ChatSubscription> RemoveChannels(IReadOnlyCollection<Guid> channelIds)
    {
        var removed = new List<ChatSubscription>();
        foreach (var subscription in _byConnection.Values)
        {
            if (channelIds.Contains(subscription.ChannelId)
                && _byConnection.TryRemove(new KeyValuePair<string, ChatSubscription>(subscription.ConnectionId, subscription)))
            {
                removed.Add(subscription);
            }
        }

        return removed;
    }
}
