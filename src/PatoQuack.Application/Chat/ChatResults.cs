using PatoQuack.Domain.Chat;

namespace PatoQuack.Application.Chat;

public enum ChatOpenStatus
{
    Opened,
    /// <summary>O canal não existe, ou a pessoa não pode ver os canais do servidor dele.</summary>
    NotFound,
}

/// <param name="Previous">O chat que a conexão lia antes (ou null), para quem chama sair do grupo dele.</param>
public sealed record ChatOpenResult(ChatOpenStatus Status, ChatSubscription? Subscription = null, ChatSubscription? Previous = null);

public enum ChatSendStatus
{
    Sent,
    /// <summary>A conexão não abriu o chat de nenhum canal.</summary>
    NoChatOpen,
    /// <summary>Não é mais membro do servidor (ou não pode mandar mensagens nele).</summary>
    NotAllowed,
    Empty,
    TooLong,
    InvalidCharacters,
    TooFast,
}

/// <param name="Message">A mensagem gravada (quando <see cref="Status"/> é Sent).</param>
public sealed record ChatSendResult(ChatSendStatus Status, ChatMessage? Message = null);

/// <summary>Página do histórico, em ordem cronológica. HasMore = há mensagens mais antigas.</summary>
public sealed record ChatHistoryPage(IReadOnlyList<ChatMessage> Messages, bool HasMore);
