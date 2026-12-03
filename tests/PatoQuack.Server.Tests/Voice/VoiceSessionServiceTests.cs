using System.Collections.Concurrent;
using Microsoft.Extensions.DependencyInjection;
using PatoQuack.Application.Voice;
using PatoQuack.Domain.Participants;
using PatoQuack.Server.Tests.Infrastructure;

namespace PatoQuack.Server.Tests.Voice;

/// <summary>
/// Presença em canais contra um PostgreSQL real: capacidade, isolamento, mute, transmissão e
/// concorrência (o lock por canal é do banco, então só faz sentido testar com o banco).
/// Cada chamada usa um escopo próprio, como cada invocação do hub em produção.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class VoiceSessionServiceTests(PostgresFixture db)
{
    // Conexões únicas por teste: o banco é compartilhado pela coleção.
    private readonly string _prefix = Guid.NewGuid().ToString("N")[..8];

    private string Conn(string id) => $"{_prefix}-{id}";

    // Usuários membros por nome dentro do teste (Ana, Bia...), todos no mesmo servidor.
    private readonly ConcurrentDictionary<string, Lazy<Task<Guid>>> _users = new();
    private TestServer? _server;

    private string? _invite;

    private async Task<Guid> ChannelAsync()
    {
        if (_server is null)
        {
            _server = await db.CreateServerAsync();
            _invite = await db.CreateUnlimitedInviteAsync(_server);
        }

        return _server.ChannelId;
    }

    /// <summary>Outro canal no mesmo servidor.</summary>
    private async Task<Guid> OtherChannelAsync()
    {
        await ChannelAsync();
        await using var services = db.CreateServices();
        await using var scope = services.CreateAsyncScope();
        var result = await scope.ServiceProvider.GetRequiredService<PatoQuack.Application.Servers.IServerService>()
            .CreateChannelAsync(_server!.OwnerId, _server.ServerId, $"c{Guid.NewGuid():N}"[..10]);
        return result.Value!.Id;
    }

    // Seguro para chamadas em paralelo (os testes de concorrência criam usuários em Task.Run).
    private async Task<Guid> UserAsync(string name)
    {
        await ChannelAsync();
        return await _users.GetOrAdd(name, n => new Lazy<Task<Guid>>(() => db.CreateMemberAsync(_invite!, n))).Value;
    }

    [Fact]
    public async Task Join_returns_participants_already_in_channel()
    {
        await using var services = db.CreateServices();
        var channel = await ChannelAsync();

        var first = await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), channel));
        var second = await RunAsync(services, async s => await s.JoinAsync(Conn("b"), await UserAsync("Bia"), channel));

        Assert.Equal(JoinStatus.Joined, first.Status);
        Assert.Empty(first.ExistingParticipants);
        Assert.Equal(JoinStatus.Joined, second.Status);
        Assert.Equal(Conn("a"), Assert.Single(second.ExistingParticipants).ConnectionId);
    }

    [Fact]
    public async Task Channels_are_isolated()
    {
        await using var services = db.CreateServices();
        var one = await ChannelAsync();
        var two = await OtherChannelAsync();

        await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), one));
        var other = await RunAsync(services, async s => await s.JoinAsync(Conn("b"), await UserAsync("Bia"), two));

        Assert.Empty(other.ExistingParticipants);
    }

    [Fact]
    public async Task Join_fails_for_unknown_channel()
    {
        await using var services = db.CreateServices();

        var result = await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), Guid.NewGuid()));

        Assert.Equal(JoinStatus.ChannelNotFound, result.Status);
        Assert.Null(await RunAsync(services, s => s.GetParticipantAsync(Conn("a"))));
    }

    [Fact]
    public async Task Join_is_refused_to_non_members()
    {
        await using var services = db.CreateServices();
        var channel = await ChannelAsync();
        var stranger = (await db.CreateUserAsync("Estranho")).Id;

        var result = await RunAsync(services, s => s.JoinAsync(Conn("x"), stranger, channel));

        Assert.Equal(JoinStatus.NotAllowed, result.Status);
        Assert.Null(await RunAsync(services, s => s.GetParticipantAsync(Conn("x"))));
    }

    [Fact]
    public async Task Participant_uses_the_user_display_name()
    {
        await using var services = db.CreateServices();
        var channel = await ChannelAsync();

        var result = await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana Maria"), channel));

        Assert.Equal("Ana Maria", result.Self!.Name);
    }

    [Fact]
    public async Task Join_fails_when_channel_is_full()
    {
        await using var services = db.CreateServices(maxParticipantsPerChannel: 1);
        var channel = await ChannelAsync();

        await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), channel));
        var result = await RunAsync(services, async s => await s.JoinAsync(Conn("b"), await UserAsync("Bia"), channel));

        Assert.Equal(JoinStatus.ChannelFull, result.Status);
        Assert.Null(await RunAsync(services, s => s.GetParticipantAsync(Conn("b"))));
    }

    [Fact]
    public async Task Same_connection_cannot_join_twice()
    {
        await using var services = db.CreateServices();
        var channel = await ChannelAsync();
        var other = await OtherChannelAsync();

        await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), channel));
        var result = await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), other));

        Assert.Equal(JoinStatus.AlreadyInChannel, result.Status);
        Assert.Equal(channel, (await RunAsync(services, s => s.GetParticipantAsync(Conn("a"))))!.ChannelId);
    }

    [Fact]
    public async Task Leave_frees_a_slot_and_keeps_the_channel()
    {
        await using var services = db.CreateServices(maxParticipantsPerChannel: 1);
        var channel = await ChannelAsync();
        await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), channel));

        var left = await RunAsync(services, s => s.LeaveAsync(Conn("a")));
        var rejoin = await RunAsync(services, async s => await s.JoinAsync(Conn("b"), await UserAsync("Bia"), channel));

        Assert.Equal("Ana", left!.Participant.Name);
        Assert.False(left.WasStreaming);
        Assert.Equal(JoinStatus.Joined, rejoin.Status);
        Assert.Null(await RunAsync(services, s => s.LeaveAsync(Conn("a"))));
    }

    [Fact]
    public async Task SetMuted_updates_state_seen_by_new_participants()
    {
        await using var services = db.CreateServices();
        var channel = await ChannelAsync();
        await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), channel));
        await RunAsync(services, s => s.SetMutedAsync(Conn("a"), true));

        var result = await RunAsync(services, async s => await s.JoinAsync(Conn("b"), await UserAsync("Bia"), channel));

        Assert.True(Assert.Single(result.ExistingParticipants).Muted);
        Assert.Null(await RunAsync(services, s => s.SetMutedAsync(Conn("ninguem"), true)));
    }

    [Fact]
    public async Task Concurrent_joins_never_exceed_capacity()
    {
        const int capacity = 6;
        await using var services = db.CreateServices(capacity);
        var channel = await ChannelAsync();

        var results = await Task.WhenAll(Enumerable.Range(0, 50).Select(i =>
            Task.Run(() => RunAsync(services, async s => await s.JoinAsync(Conn($"c{i}"), await UserAsync($"P{i}"), channel)))));

        Assert.Equal(capacity, results.Count(r => r.Status == JoinStatus.Joined));
    }

    [Fact]
    public async Task Concurrent_join_and_leave_keeps_channel_consistent()
    {
        await using var services = db.CreateServices();
        var channel = await ChannelAsync();

        await Task.WhenAll(Enumerable.Range(0, 50).Select(i => Task.Run(async () =>
        {
            var id = Conn($"c{i}");
            var result = await RunAsync(services, async s => await s.JoinAsync(id, await UserAsync("P"), channel));
            if (result.Status == JoinStatus.Joined)
            {
                await RunAsync(services, s => s.LeaveAsync(id));
            }
        })));

        var last = await RunAsync(services, async s => await s.JoinAsync(Conn("final"), await UserAsync("F"), channel));
        Assert.Equal(JoinStatus.Joined, last.Status);
        Assert.Empty(last.ExistingParticipants);
    }

    [Fact]
    public async Task Camera_and_screen_are_independent_and_several_people_can_stream()
    {
        await using var services = db.CreateServices();
        var channel = await ChannelAsync();
        await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), channel));
        await RunAsync(services, async s => await s.JoinAsync(Conn("b"), await UserAsync("Bia"), channel));

        Assert.Equal(StreamChangeStatus.Changed, (await RunAsync(services, s => s.SetStreamAsync(Conn("a"), StreamKind.Camera, true))).Status);
        var both = await RunAsync(services, s => s.SetStreamAsync(Conn("a"), StreamKind.Screen, true));
        Assert.Equal(StreamChangeStatus.Changed, both.Status);
        Assert.True(both.Self!.Camera && both.Self.Screen);
        Assert.Equal(StreamChangeStatus.Unchanged, (await RunAsync(services, s => s.SetStreamAsync(Conn("a"), StreamKind.Camera, true))).Status);

        // Outra pessoa transmite ao mesmo tempo; desligar o que não está ligado não muda nada.
        Assert.Equal(StreamChangeStatus.Changed, (await RunAsync(services, s => s.SetStreamAsync(Conn("b"), StreamKind.Screen, true))).Status);
        Assert.Equal(StreamChangeStatus.Unchanged, (await RunAsync(services, s => s.SetStreamAsync(Conn("b"), StreamKind.Camera, false))).Status);

        // Quem entra vê o que cada um transmite.
        var joined = await RunAsync(services, async s => await s.JoinAsync(Conn("c"), await UserAsync("Caio"), channel));
        var ana = Assert.Single(joined.ExistingParticipants, p => p.ConnectionId == Conn("a"));
        var bia = Assert.Single(joined.ExistingParticipants, p => p.ConnectionId == Conn("b"));
        Assert.True(ana.Camera && ana.Screen);
        Assert.True(!bia.Camera && bia.Screen);

        // Desligar um tipo mantém o outro.
        var cameraOff = await RunAsync(services, s => s.SetStreamAsync(Conn("a"), StreamKind.Camera, false));
        Assert.Equal(StreamChangeStatus.Changed, cameraOff.Status);
        Assert.True(!cameraOff.Self!.Camera && cameraOff.Self.Screen);

        Assert.Equal(StreamChangeStatus.NotInChannel, (await RunAsync(services, s => s.SetStreamAsync(Conn("zz"), StreamKind.Camera, true))).Status);
    }

    [Fact]
    public async Task Leaving_reports_and_ends_every_stream()
    {
        await using var services = db.CreateServices();
        var channel = await ChannelAsync();
        await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), channel));
        await RunAsync(services, s => s.SetStreamAsync(Conn("a"), StreamKind.Camera, true));
        await RunAsync(services, s => s.SetStreamAsync(Conn("a"), StreamKind.Screen, true));

        var left = await RunAsync(services, s => s.LeaveAsync(Conn("a")));
        Assert.True(left!.WasStreaming);
        Assert.Equal([StreamKind.Camera, StreamKind.Screen], left.StoppedStreams);

        // A mesma conexão entrando de novo começa sem transmitir nada.
        await RunAsync(services, async s => await s.JoinAsync(Conn("a"), await UserAsync("Ana"), channel));
        var joined = await RunAsync(services, async s => await s.JoinAsync(Conn("b"), await UserAsync("Bia"), channel));
        Assert.False(Assert.Single(joined.ExistingParticipants).Streaming);
    }

    [Fact]
    public async Task Concurrent_stream_changes_are_not_lost()
    {
        await using var services = db.CreateServices(maxParticipantsPerChannel: 7);
        var channel = await ChannelAsync();
        for (var i = 0; i < 6; i++)
        {
            var n = i;
            await RunAsync(services, async s => await s.JoinAsync(Conn($"p{n}"), await UserAsync($"P{n}"), channel));
        }

        // Todos começam a transmitir câmera e tela ao mesmo tempo: nenhuma mudança se perde.
        var results = await Task.WhenAll(Enumerable.Range(0, 6).SelectMany(i => new[]
        {
            Task.Run(() => RunAsync(services, s => s.SetStreamAsync(Conn($"p{i}"), StreamKind.Camera, true))),
            Task.Run(() => RunAsync(services, s => s.SetStreamAsync(Conn($"p{i}"), StreamKind.Screen, true))),
        }));

        Assert.All(results, r => Assert.Equal(StreamChangeStatus.Changed, r.Status));
        var joined = await RunAsync(services, async s => await s.JoinAsync(Conn("x"), await UserAsync("X"), channel));
        Assert.Equal(JoinStatus.Joined, joined.Status);
        Assert.Equal(6, joined.ExistingParticipants.Count(p => p.Camera && p.Screen));
    }

    private static async Task<T> RunAsync<T>(IServiceProvider services, Func<IVoiceSessionService, Task<T>> action)
    {
        await using var scope = services.CreateAsyncScope();
        return await action(scope.ServiceProvider.GetRequiredService<IVoiceSessionService>());
    }
}
