using PatoQuack.Domain.Channels;
using PatoQuack.Domain.Participants;

namespace PatoQuack.Application.Voice;

public enum JoinStatus
{
    Joined,
    ChannelNotFound,
    /// <summary>O usuário não tem permissão de voz no servidor do canal (não é membro).</summary>
    NotAllowed,
    ChannelFull,
    AlreadyInChannel,
}

/// <param name="Status">Resultado.</param>
/// <param name="Self">Quem entrou (null se não entrou).</param>
/// <param name="ExistingParticipants">
/// Quem já estava no canal, sem incluir quem entrou (com o que cada um transmite).
/// </param>
public sealed record JoinResult(
    JoinStatus Status,
    Participant? Self,
    IReadOnlyList<Participant> ExistingParticipants)
{
    public static JoinResult NotFound { get; } = new(JoinStatus.ChannelNotFound, null, []);
    public static JoinResult NotAllowed { get; } = new(JoinStatus.NotAllowed, null, []);
    public static JoinResult Full { get; } = new(JoinStatus.ChannelFull, null, []);
    public static JoinResult AlreadyInChannel { get; } = new(JoinStatus.AlreadyInChannel, null, []);
}

/// <param name="Participant">Quem saiu.</param>
/// <param name="StoppedStreams">O que a pessoa transmitia (encerrado junto com a saída).</param>
public sealed record LeaveResult(Participant Participant, IReadOnlyList<StreamKind> StoppedStreams)
{
    public bool WasStreaming => StoppedStreams.Count > 0;
}

public enum StreamChangeStatus
{
    /// <summary>A transmissão daquele tipo foi ligada ou desligada.</summary>
    Changed,
    /// <summary>Já estava no estado pedido (nada a avisar).</summary>
    Unchanged,
    NotInChannel,
}

/// <param name="Status">Resultado.</param>
/// <param name="Self">Quem pediu (já com o estado novo), ou null se não estiver em canal.</param>
public sealed record StreamChangeResult(StreamChangeStatus Status, Participant? Self)
{
    public static StreamChangeResult NotInChannel { get; } = new(StreamChangeStatus.NotInChannel, null);
}

/// <summary>Canal travado junto com o participante que está nele.</summary>
internal readonly record struct LockedPresence(Participant Self, VoiceChannel Channel);
