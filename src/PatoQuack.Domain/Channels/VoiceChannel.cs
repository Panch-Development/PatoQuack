using PatoQuack.Domain.Common;

namespace PatoQuack.Domain.Channels;

/// <summary>
/// Canal de voz de um servidor. É permanente (sobrevive a quem entra e sai). Quem transmite o quê
/// fica em cada participante (<see cref="Participants.Participant"/>).
/// </summary>
public sealed class VoiceChannel
{
    // Usado pelo EF Core para materializar a entidade.
    private VoiceChannel()
    {
        Name = string.Empty;
    }

    public VoiceChannel(Guid id, Guid serverId, string name, DateTimeOffset createdAt)
    {
        Name = DisplayName.Normalize(name) ?? throw new ArgumentException("Nome de canal inválido.", nameof(name));
        Id = id;
        ServerId = serverId;
        CreatedAt = createdAt;
    }

    public Guid Id { get; private set; }

    public Guid ServerId { get; private set; }

    public string Name { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public void Rename(string name) =>
        Name = DisplayName.Normalize(name) ?? throw new ArgumentException("Nome de canal inválido.", nameof(name));
}
