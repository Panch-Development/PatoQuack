using PatoQuack.Server.Chat;
using PatoQuack.Server.Rooms;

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
    Task StreamStopped(string connectionId, string kind);
    /// <summary>
    /// Só para quem transmite: alguém começou (true) ou parou (false) de assistir. Assistir vale
    /// para tudo o que a pessoa transmite (câmera e tela vão juntas, como uma transmissão só).
    /// </summary>
    Task ViewerChanged(string viewerConnectionId, bool watching);

    /// <summary>Mensagem nova no chat aberto (para todos com esse chat aberto, inclusive quem enviou).</summary>
    Task ChatMessage(ChatMessageDto message);
    /// <summary>Alguém está digitando no chat aberto (para os outros com esse chat aberto).</summary>
    Task UserTyping(string connectionId, string name);

    /// <summary>Você foi tirado da chamada e/ou do chat pelo servidor (saiu do servidor, servidor apagado…).</summary>
    Task Kicked(string reason);

    Task ReceiveOffer(string fromConnectionId, SessionDescriptionDto offer);
    Task ReceiveAnswer(string fromConnectionId, SessionDescriptionDto answer);
    Task ReceiveIceCandidate(string fromConnectionId, IceCandidateDto candidate);
}

/// <summary>Participante como o cliente o vê (com o que está transmitindo).</summary>
public sealed record ParticipantDto(string ConnectionId, string Name, bool Muted, bool Camera = false, bool Screen = false);

/// <summary>Resposta do <c>JoinRoom</c>: quem já estava na sala (e o que cada um transmite).</summary>
public sealed record JoinRoomResultDto(IReadOnlyList<ParticipantDto> Participants);

/// <summary>Nomes dos tipos de transmissão no protocolo.</summary>
public static class StreamKinds
{
    public const string Camera = "camera";
    public const string Screen = "screen";

    public static string Name(StreamKind kind) => kind == StreamKind.Camera ? Camera : Screen;

    public static StreamKind Parse(string? kind) => kind switch
    {
        Camera => StreamKind.Camera,
        Screen => StreamKind.Screen,
        _ => throw new Microsoft.AspNetCore.SignalR.HubException("Tipo de transmissão inválido."),
    };
}

/// <summary>Equivalente ao <c>RTCSessionDescriptionInit</c> do navegador.</summary>
public sealed record SessionDescriptionDto(string Type, string Sdp);

/// <summary>Equivalente ao <c>RTCIceCandidateInit</c> do navegador.</summary>
public sealed record IceCandidateDto(string? Candidate, string? SdpMid, int? SdpMLineIndex, string? UsernameFragment);

public sealed class VoiceOptions
{
    public const string SectionName = "Voice";

    /// <summary>
    /// Limite de participantes por sala. Em malha P2P cada pessoa envia o áudio para todas as
    /// outras; 8 ainda é viável porque o vídeo só vai para quem assiste (WatchStream).
    /// </summary>
    public int MaxParticipantsPerRoom { get; set; } = 8;
}
