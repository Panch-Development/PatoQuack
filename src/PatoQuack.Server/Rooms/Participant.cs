namespace PatoQuack.Server.Rooms;

/// <summary>Um participante conectado a uma sala de voz.</summary>
/// <param name="ConnectionId">Id da conexão SignalR (identifica o peer na sinalização).</param>
/// <param name="Name">Nome de exibição.</param>
/// <param name="Room">Nome normalizado da sala.</param>
/// <param name="Muted">Se o participante está com o microfone mutado.</param>
/// <param name="UserId">Conta dona da conexão (para tirar a pessoa da sala ao sair do servidor).</param>
/// <param name="Camera">Transmitindo a câmera.</param>
/// <param name="Screen">Transmitindo a tela.</param>
public sealed record Participant(
    string ConnectionId, string Name, string Room, bool Muted = false, string UserId = "",
    bool Camera = false, bool Screen = false)
{
    public bool Streaming => Camera || Screen;

    public bool IsStreaming(StreamKind kind) => kind == StreamKind.Camera ? Camera : Screen;

    public Participant WithStream(StreamKind kind, bool on) =>
        kind == StreamKind.Camera ? this with { Camera = on } : this with { Screen = on };
}

/// <summary>O que se transmite. Cada pessoa pode transmitir os dois ao mesmo tempo.</summary>
public enum StreamKind
{
    Camera,
    Screen,
}
