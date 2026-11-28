using System.Collections.Concurrent;

namespace PatoQuack.Server.Chat;

/// <summary>
/// Qual chat cada conexão está lendo (no máximo um por conexão). É separado da sala de voz: dá para
/// ler e mandar mensagens num canal sem estar na chamada dele. As mensagens vão para o grupo do
/// chat (<see cref="GroupName"/>), que reúne quem está na chamada e quem só abriu o chat.
/// Só guarda a assinatura; entrar e sair dos grupos do SignalR fica com quem chama.
/// </summary>
public sealed class ChatPresence
{
    private readonly ConcurrentDictionary<string, Subscription> _byConnection = new();

    /// <param name="Channel">Id do canal (texto invariante, como a sala de voz).</param>
    /// <param name="UserId">Conta dona da conexão (para tirar a pessoa ao sair do servidor).</param>
    public sealed record Subscription(string ConnectionId, string Channel, string UserId);

    public static string GroupName(string channel) => $"chat:{channel}";

    public string? GetChannel(string connectionId) =>
        _byConnection.TryGetValue(connectionId, out var s) ? s.Channel : null;

    /// <summary>Passa a ler <paramref name="channel"/>. Devolve o canal lido antes (ou null).</summary>
    public string? Set(string connectionId, string channel, string userId)
    {
        string? previous = null;
        _byConnection.AddOrUpdate(
            connectionId,
            _ => new Subscription(connectionId, channel, userId),
            (_, old) =>
            {
                previous = old.Channel;
                return new Subscription(connectionId, channel, userId);
            });
        return previous == channel ? null : previous;
    }

    /// <summary>Para de ler. Devolve o canal que estava aberto (ou null).</summary>
    public string? Remove(string connectionId) =>
        _byConnection.TryRemove(connectionId, out var s) ? s.Channel : null;

    /// <summary>Remove só se a conexão ainda estiver lendo esse canal (não desfaz uma troca recente).</summary>
    public bool RemoveIf(string connectionId, string channel) =>
        _byConnection.TryGetValue(connectionId, out var s) && s.Channel == channel
        && _byConnection.TryRemove(new KeyValuePair<string, Subscription>(connectionId, s));

    public IReadOnlyList<Subscription> InChannels(IReadOnlyCollection<string> channels, string? userId = null) =>
        _byConnection.Values
            .Where(s => channels.Contains(s.Channel) && (userId is null || s.UserId == userId))
            .ToList();
}
