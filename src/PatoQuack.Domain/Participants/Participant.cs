using PatoQuack.Domain.Common;

namespace PatoQuack.Domain.Participants;

/// <summary>Presença de uma conexão num canal de voz. Some quando a conexão sai ou cai.</summary>
public sealed class Participant
{
    public const int MaxConnectionIdLength = 128;

    // Usado pelo EF Core para materializar a entidade.
    private Participant()
    {
        ConnectionId = string.Empty;
        Name = string.Empty;
    }

    public Participant(string connectionId, Guid userId, string name, Guid channelId, DateTimeOffset joinedAt)
    {
        ArgumentException.ThrowIfNullOrEmpty(connectionId);
        ConnectionId = connectionId;
        UserId = userId;
        Name = DisplayName.Normalize(name) ?? throw new ArgumentException("Nome inválido.", nameof(name));
        ChannelId = channelId;
        JoinedAt = joinedAt;
    }

    /// <summary>Id da conexão SignalR (identifica o peer na sinalização).</summary>
    public string ConnectionId { get; private set; }

    /// <summary>Usuário dono da conexão (a mesma pessoa pode estar em várias abas).</summary>
    public Guid UserId { get; private set; }

    /// <summary>Nome de exibição no momento da entrada.</summary>
    public string Name { get; private set; }

    public Guid ChannelId { get; private set; }

    /// <summary>Se o participante está com o microfone mutado.</summary>
    public bool Muted { get; private set; }

    /// <summary>Se está transmitindo a câmera.</summary>
    public bool Camera { get; private set; }

    /// <summary>Se está transmitindo a tela.</summary>
    public bool Screen { get; private set; }

    public DateTimeOffset JoinedAt { get; private set; }

    /// <summary>Se transmite alguma coisa (câmera e/ou tela).</summary>
    public bool Streaming => Camera || Screen;

    public void SetMuted(bool muted) => Muted = muted;

    public bool IsStreaming(StreamKind kind) => kind == StreamKind.Camera ? Camera : Screen;

    /// <summary>Liga ou desliga a transmissão de um tipo. Retorna se o estado mudou.</summary>
    public bool SetStream(StreamKind kind, bool on)
    {
        if (IsStreaming(kind) == on)
        {
            return false;
        }

        if (kind == StreamKind.Camera)
        {
            Camera = on;
        }
        else
        {
            Screen = on;
        }

        return true;
    }
}
