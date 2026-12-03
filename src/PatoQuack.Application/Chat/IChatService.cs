namespace PatoQuack.Application.Chat;

/// <summary>
/// Chat de texto dos canais. Cada conexão lê no máximo um chat por vez, aberto com
/// <see cref="OpenAsync"/>, sem precisar estar na chamada do canal. Cada ação confere de novo, no
/// banco, que a pessoa ainda é membro do servidor (pode ter saído ou o servidor pode ter sido apagado).
/// </summary>
public interface IChatService
{
    int MaxMessageLength { get; }

    /// <summary>
    /// Passa a ler o chat do canal (deixando o anterior). A assinatura é gravada ANTES de conferir a
    /// permissão: se a pessoa for tirada do servidor no meio, ou a remoção já a encontra assinada,
    /// ou a conferência já vê que ela não é mais membro.
    /// </summary>
    Task<ChatOpenResult> OpenAsync(string connectionId, Guid userId, Guid channelId, CancellationToken cancellationToken = default);

    /// <summary>Para de ler o chat. Devolve a assinatura que estava aberta (ou null).</summary>
    ChatSubscription? Close(string connectionId);

    /// <summary>A conexão ainda lê o chat deste canal?</summary>
    bool IsReading(string connectionId, Guid channelId);

    /// <summary>Conexões do usuário que leem o chat de algum canal do servidor.</summary>
    IReadOnlyList<string> ListConnections(Guid userId, Guid serverId);

    /// <summary>Fecha o chat de quem lia estes canais (apagados). Devolve as assinaturas fechadas.</summary>
    IReadOnlyList<ChatSubscription> CloseChannels(IReadOnlyCollection<Guid> channelIds);

    Task<ChatSendResult> SendAsync(string connectionId, string? text, CancellationToken cancellationToken = default);

    /// <summary>Página do histórico do chat aberto (as mais recentes antes de <paramref name="beforeId"/>). Null se não houver chat aberto permitido.</summary>
    Task<ChatHistoryPage?> GetHistoryAsync(string connectionId, long? beforeId, CancellationToken cancellationToken = default);

    /// <summary>O chat em que a conexão pode avisar "digitando" agora (respeitando o limite), ou null.</summary>
    ChatSubscription? TryTyping(string connectionId);

    /// <summary>A conexão caiu: fecha o chat dela e esquece os contadores.</summary>
    void Forget(string connectionId);

    /// <summary>Apaga mensagens mais antigas que a retenção. Retorna quantas (0 se a retenção estiver desligada).</summary>
    Task<int> DeleteExpiredAsync(CancellationToken cancellationToken = default);
}
