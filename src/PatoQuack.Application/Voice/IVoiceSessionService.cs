using PatoQuack.Domain.Participants;

namespace PatoQuack.Application.Voice;

/// <summary>
/// Casos de uso da presença em canais de voz: entrar, sair, mutar e transmitir. O hub SignalR
/// (ou qualquer outro adaptador) depende só desta interface.
/// </summary>
public interface IVoiceSessionService
{
    int MaxParticipantsPerChannel { get; }

    /// <summary>
    /// Coloca a conexão do usuário no canal se ele existir, o usuário puder entrar na voz daquele
    /// servidor e houver vaga. A checagem de capacidade e a inserção são atômicas.
    /// </summary>
    Task<JoinResult> JoinAsync(string connectionId, Guid userId, Guid channelId, CancellationToken cancellationToken = default);

    /// <summary>Tira a conexão do canal em que estiver (encerrando as transmissões dela). Null se não estava em canal.</summary>
    Task<LeaveResult?> LeaveAsync(string connectionId, CancellationToken cancellationToken = default);

    Task<Participant?> GetParticipantAsync(string connectionId, CancellationToken cancellationToken = default);

    /// <summary>Atualiza o estado de mute. Retorna o participante atualizado, ou null se não estiver em canal.</summary>
    Task<Participant?> SetMutedAsync(string connectionId, bool muted, CancellationToken cancellationToken = default);

    /// <summary>
    /// Liga ou desliga a transmissão de um tipo (câmera ou tela) da conexão. Cada pessoa pode
    /// transmitir os dois tipos, e várias pessoas podem transmitir no mesmo canal.
    /// </summary>
    Task<StreamChangeResult> SetStreamAsync(string connectionId, StreamKind kind, bool on, CancellationToken cancellationToken = default);

    /// <summary>
    /// Apaga toda a presença (e, com ela, as transmissões). Chamado na subida do servidor: as conexões
    /// SignalR anteriores morreram junto com o processo. Servidores e canais são mantidos.
    /// </summary>
    Task ResetPresenceAsync(CancellationToken cancellationToken = default);
}
