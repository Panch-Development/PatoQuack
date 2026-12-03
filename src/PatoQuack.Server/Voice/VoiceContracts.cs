namespace PatoQuack.Server.Voice;

/// <summary>
/// Métodos que o servidor chama nos clientes. Usar um hub fortemente tipado evita
/// erro de digitação no nome dos eventos e documenta o protocolo em um lugar só.
/// Os nomes aqui são exatamente os que o JavaScript escuta com <c>connection.on(...)</c>.
/// </summary>
public interface IVoiceClient
{
    Task UserJoined(string connectionId, string name);
    Task UserLeft(string connectionId);
    Task UserMuted(string connectionId, bool muted);

    /// <summary>Alguém começou a transmitir <paramref name="kind"/> ("camera" ou "screen").</summary>
    Task StreamStarted(string connectionId, string name, string kind);

    /// <summary>Alguém parou de transmitir <paramref name="kind"/> ("camera" ou "screen").</summary>
    Task StreamStopped(string connectionId, string kind);

    /// <summary>
    /// Só para quem transmite: alguém começou (true) ou parou (false) de assistir. Assistir vale
    /// para tudo o que a pessoa transmite (câmera e tela vão juntas, como uma transmissão só).
    /// </summary>
    Task ViewerChanged(string viewerConnectionId, bool watching);

    /// <summary>Mensagem nova no chat aberto (inclusive para quem enviou).</summary>
    Task ChatMessage(ChatMessageDto message);

    /// <summary>Alguém está digitando no chat aberto (vai com o nome: nem todos estão na chamada).</summary>
    Task UserTyping(string connectionId, string name);

    /// <summary>
    /// O canal foi apagado (ou o servidor dele). Chega para quem estava na chamada e para quem lia o
    /// chat dele, que já saíram de ambos.
    /// </summary>
    Task ChannelDeleted(string channelId);

    /// <summary>Você foi tirado da chamada e do chat pelo servidor (ex.: saiu do servidor).</summary>
    /// <param name="reason">Motivo, para mostrar.</param>
    /// <param name="call">Saiu da chamada em que estava.</param>
    /// <param name="chat">O chat que lia foi fechado.</param>
    Task Kicked(string reason, bool call, bool chat);

    Task ReceiveOffer(string fromConnectionId, SessionDescriptionDto offer);
    Task ReceiveAnswer(string fromConnectionId, SessionDescriptionDto answer);
    Task ReceiveIceCandidate(string fromConnectionId, IceCandidateDto candidate);
}

/// <summary>
/// Mensagem como o cliente a vê. <see cref="AuthorConnectionId"/> só vem nas mensagens ao vivo
/// (o cliente sabe quais são dele e tira o "digitando"); no histórico é null.
/// </summary>
public sealed record ChatMessageDto(long Id, string AuthorName, string Text, DateTimeOffset SentAt, string? AuthorConnectionId);

/// <summary>Página do histórico, em ordem cronológica. HasMore = há mensagens mais antigas.</summary>
public sealed record ChatHistoryDto(IReadOnlyList<ChatMessageDto> Messages, bool HasMore);

/// <summary>Participante como o cliente o vê (com o que está transmitindo).</summary>
public sealed record ParticipantDto(string ConnectionId, string Name, bool Muted, bool Camera = false, bool Screen = false);

/// <summary>Resposta do <c>JoinChannel</c>: quem já estava no canal (e o que cada um transmite).</summary>
public sealed record JoinChannelResultDto(IReadOnlyList<ParticipantDto> Participants);

/// <summary>Equivalente ao <c>RTCSessionDescriptionInit</c> do navegador.</summary>
public sealed record SessionDescriptionDto(string Type, string Sdp);

/// <summary>Equivalente ao <c>RTCIceCandidateInit</c> do navegador.</summary>
public sealed record IceCandidateDto(string? Candidate, string? SdpMid, int? SdpMLineIndex, string? UsernameFragment);
