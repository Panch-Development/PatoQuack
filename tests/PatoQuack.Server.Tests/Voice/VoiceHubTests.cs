using System.Net.Http.Json;
using System.Threading.Channels;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;
using PatoQuack.Server.Api;
using PatoQuack.Server.Tests.Infrastructure;
using PatoQuack.Server.Voice;

namespace PatoQuack.Server.Tests.Voice;

/// <summary>
/// Testes de integração: sobem o servidor em memória (com PostgreSQL no Docker) e conectam
/// clientes SignalR reais, cada um logado como um usuário (cookie de sessão).
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class VoiceHubTests(PostgresFixture db) : IAsyncDisposable
{
    private readonly List<TestClient> _clients = [];
    private TestSession? _owner;
    private ServerDto? _server;
    private string? _invite;

    [Fact]
    public async Task Join_returns_existing_participants_with_user_names_and_notifies_others()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");

        var anaSees = await ana.JoinAsync(await ChannelAsync());
        var biaSees = await bia.JoinAsync(await ChannelAsync());

        Assert.Empty(anaSees);
        var existing = Assert.Single(biaSees);
        Assert.Equal(ana.Id, existing.ConnectionId);
        Assert.Equal("Ana", existing.Name);

        Assert.Equal([bia.Id, "Bia"], await ana.NextAsync("UserJoined"));
    }

    [Fact]
    public async Task Connecting_without_login_is_rejected()
    {
        var server = db.Factory.Server;
        var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(server.BaseAddress, VoiceHub.Path), options =>
            {
                options.Transports = HttpTransportType.LongPolling;
                options.HttpMessageHandlerFactory = _ => server.CreateHandler();
            })
            .Build();

        var ex = await Assert.ThrowsAsync<HttpRequestException>(() => connection.StartAsync());
        Assert.Equal(System.Net.HttpStatusCode.Unauthorized, ex.StatusCode);
    }

    [Fact]
    public async Task Non_members_cannot_join_the_channel()
    {
        var stranger = await ConnectAsync("Estranho", joinServer: false);

        var ex = await Assert.ThrowsAsync<HubException>(async () => await stranger.JoinAsync(await ChannelAsync()));

        Assert.Contains("Canal não encontrado", ex.Message);
    }

    [Fact]
    public async Task Offer_answer_and_candidates_are_relayed_with_sender_id()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        await ana.JoinAsync(await ChannelAsync());
        await bia.JoinAsync(await ChannelAsync());

        await bia.Connection.InvokeAsync("SendOffer", ana.Id, new SessionDescriptionDto("offer", "v=0 offer"));
        var offer = await ana.NextAsync("ReceiveOffer");
        Assert.Equal(bia.Id, offer[0]);
        Assert.Equal("v=0 offer", ((SessionDescriptionDto)offer[1]!).Sdp);

        await ana.Connection.InvokeAsync("SendAnswer", bia.Id, new SessionDescriptionDto("answer", "v=0 answer"));
        Assert.Equal(ana.Id, (await bia.NextAsync("ReceiveAnswer"))[0]);

        await ana.Connection.InvokeAsync("SendIceCandidate", bia.Id, new IceCandidateDto("candidate:1 1 udp 1 1.2.3.4 5 typ host", "0", 0, null));
        var ice = await bia.NextAsync("ReceiveIceCandidate");
        Assert.Equal(ana.Id, ice[0]);
        Assert.Equal("0", ((IceCandidateDto)ice[1]!).SdpMid);
    }

    [Fact]
    public async Task Signaling_to_a_connection_in_another_channel_is_rejected()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        await ana.JoinAsync(await ChannelAsync());
        await bia.JoinAsync(await OtherChannelAsync());

        var ex = await Assert.ThrowsAsync<HubException>(() =>
            bia.Connection.InvokeAsync("SendOffer", ana.Id, new SessionDescriptionDto("offer", "v=0")));

        Assert.Contains("não está no seu canal", ex.Message);
    }

    [Fact]
    public async Task Signaling_without_joining_a_channel_is_rejected()
    {
        var ana = await ConnectAsync("Ana");
        var intruder = await ConnectAsync("Intruso");
        await ana.JoinAsync(await ChannelAsync());

        await Assert.ThrowsAsync<HubException>(() =>
            intruder.Connection.InvokeAsync("SendIceCandidate", ana.Id, new IceCandidateDto("x", "0", 0, null)));
    }

    [Fact]
    public async Task Channel_is_limited_to_eight_participants()
    {
        for (var i = 0; i < 8; i++)
        {
            await (await ConnectAsync($"P{i}")).JoinAsync(await ChannelAsync());
        }

        var seventh = await ConnectAsync("P9");
        var channel = await ChannelAsync();
        var ex = await Assert.ThrowsAsync<HubException>(() => seventh.JoinAsync(channel));

        Assert.Contains("cheio", ex.Message);
    }

    [Theory]
    [InlineData("")]
    [InlineData("nao-e-guid")]
    public async Task Invalid_channel_id_is_rejected(string channelId)
    {
        var client = await ConnectAsync("Ana");
        await Assert.ThrowsAsync<HubException>(() => client.JoinAsync(channelId));
    }

    [Fact]
    public async Task Joining_an_unknown_channel_is_rejected()
    {
        var client = await ConnectAsync("Ana");
        var ex = await Assert.ThrowsAsync<HubException>(() => client.JoinAsync(Guid.NewGuid().ToString()));
        Assert.Contains("Canal não encontrado", ex.Message);
    }

    [Fact]
    public async Task Leaving_and_disconnecting_notify_the_channel()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        var caio = await ConnectAsync("Caio");
        await ana.JoinAsync(await ChannelAsync());
        await bia.JoinAsync(await ChannelAsync());
        await caio.JoinAsync(await ChannelAsync());

        await bia.Connection.InvokeAsync("LeaveChannel");
        Assert.Equal(bia.Id, (await ana.NextAsync("UserLeft"))[0]);

        var caioId = caio.Id; // ConnectionId vira null depois do StopAsync
        await caio.Connection.StopAsync();
        Assert.Equal(caioId, (await ana.NextAsync("UserLeft"))[0]);
    }

    [Fact]
    public async Task SetMuted_notifies_others()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        await ana.JoinAsync(await ChannelAsync());
        await bia.JoinAsync(await ChannelAsync());

        await bia.Connection.InvokeAsync("SetMuted", true);

        Assert.Equal([bia.Id, true], await ana.NextAsync("UserMuted"));
    }

    [Fact]
    public async Task StartStream_notifies_channel_and_new_joiners_see_what_each_one_streams()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        await ana.JoinAsync(await ChannelAsync());
        await bia.JoinAsync(await ChannelAsync());

        await ana.Connection.InvokeAsync("StartStream", "camera");
        Assert.Equal([ana.Id, "Ana", "camera"], await bia.NextAsync("StreamStarted"));
        Assert.Equal([ana.Id, "Ana", "camera"], await ana.NextAsync("StreamStarted"));

        await ana.Connection.InvokeAsync("StartStream", "screen");
        Assert.Equal([ana.Id, "Ana", "screen"], await bia.NextAsync("StreamStarted"));

        // Repetir o que já está no ar não avisa de novo.
        await ana.Connection.InvokeAsync("StartStream", "camera");
        Assert.Equal([ana.Id, "Ana", "screen"], await ana.NextAsync("StreamStarted"));
        Assert.False(ana.HasPending("StreamStarted"));
        Assert.False(bia.HasPending("StreamStarted"));

        var caio = await ConnectAsync("Caio");
        var existing = await caio.JoinAsync(await ChannelAsync());
        Assert.Equal(new ParticipantDto(ana.Id, "Ana", false, Camera: true, Screen: true), existing.Single(p => p.ConnectionId == ana.Id));
        Assert.Equal(new ParticipantDto(bia.Id, "Bia", false), existing.Single(p => p.ConnectionId == bia.Id));
    }

    [Fact]
    public async Task Several_people_can_stream_in_the_same_channel()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        var caio = await ConnectAsync("Caio");
        var other = await ConnectAsync("Outro");
        await ana.JoinAsync(await ChannelAsync());
        await bia.JoinAsync(await ChannelAsync());
        await caio.JoinAsync(await ChannelAsync());
        await other.JoinAsync(await OtherChannelAsync());

        await ana.Connection.InvokeAsync("StartStream", "screen");
        await bia.Connection.InvokeAsync("StartStream", "screen");
        Assert.Equal([ana.Id, "Ana", "screen"], await caio.NextAsync("StreamStarted"));
        Assert.Equal([bia.Id, "Bia", "screen"], await caio.NextAsync("StreamStarted"));

        // Outro canal não recebe nada.
        Assert.False(other.HasPending("StreamStarted"));
    }

    [Theory]
    [InlineData("")]
    [InlineData("video")]
    [InlineData("Camera")]
    public async Task Invalid_stream_kind_is_rejected(string kind)
    {
        var ana = await ConnectAsync("Ana");
        await ana.JoinAsync(await ChannelAsync());

        var ex = await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync("StartStream", kind));
        Assert.Contains("Tipo de transmissão inválido", ex.Message);
        await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync("StopStream", kind));
    }

    [Fact]
    public async Task StartStream_without_channel_is_rejected()
    {
        var client = await ConnectAsync("Ana");
        await Assert.ThrowsAsync<HubException>(() => client.Connection.InvokeAsync("StartStream", "camera"));
    }

    [Fact]
    public async Task StopStream_stops_only_that_kind_and_notifies_the_channel()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        await ana.JoinAsync(await ChannelAsync());
        await bia.JoinAsync(await ChannelAsync());

        await ana.Connection.InvokeAsync("StartStream", "camera");
        await ana.Connection.InvokeAsync("StartStream", "screen");
        await ana.Connection.InvokeAsync("StopStream", "camera");
        Assert.Equal([ana.Id, "camera"], await bia.NextAsync("StreamStopped"));

        // Parar o que não está no ar não avisa ninguém.
        await ana.Connection.InvokeAsync("StopStream", "camera");
        await bia.Connection.InvokeAsync("StopStream", "screen");
        Assert.Equal([ana.Id, "camera"], await ana.NextAsync("StreamStopped")); // o aviso do primeiro StopStream
        Assert.False(bia.HasPending("StreamStopped"));
        Assert.False(ana.HasPending("StreamStopped"));

        var caio = await ConnectAsync("Caio");
        var seen = (await caio.JoinAsync(await ChannelAsync())).Single(p => p.ConnectionId == ana.Id);
        Assert.False(seen.Camera);
        Assert.True(seen.Screen);
    }

    [Fact]
    public async Task Leaving_or_disconnecting_ends_every_stream()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        await ana.JoinAsync(await ChannelAsync());
        await bia.JoinAsync(await ChannelAsync());

        await ana.Connection.InvokeAsync("StartStream", "camera");
        await ana.Connection.InvokeAsync("StartStream", "screen");
        await ana.Connection.InvokeAsync("LeaveChannel");
        Assert.Equal([ana.Id, "camera"], await bia.NextAsync("StreamStopped"));
        Assert.Equal([ana.Id, "screen"], await bia.NextAsync("StreamStopped"));
        Assert.Equal(ana.Id, (await bia.NextAsync("UserLeft"))[0]);

        await bia.Connection.InvokeAsync("StartStream", "screen");
        var biaId = bia.Id;
        var caio = await ConnectAsync("Caio");
        await caio.JoinAsync(await ChannelAsync());
        await bia.Connection.StopAsync();
        Assert.Equal([biaId, "screen"], await caio.NextAsync("StreamStopped"));

        var dani = await ConnectAsync("Dani");
        Assert.DoesNotContain(await dani.JoinAsync(await ChannelAsync()), p => p.Camera || p.Screen);
    }

    [Fact]
    public async Task Watching_is_announced_only_to_the_chosen_streamer()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        var caio = await ConnectAsync("Caio");
        var other = await ConnectAsync("Outro");
        await ana.JoinAsync(await ChannelAsync());
        await bia.JoinAsync(await ChannelAsync());
        await caio.JoinAsync(await ChannelAsync());
        await other.JoinAsync(await OtherChannelAsync());

        // Ana ainda não transmite: assistir não avisa ninguém.
        await bia.Connection.InvokeAsync("WatchStream", ana.Id, true);

        await ana.Connection.InvokeAsync("StartStream", "camera");
        await caio.Connection.InvokeAsync("StartStream", "screen");
        await bia.Connection.InvokeAsync("WatchStream", ana.Id, true);
        Assert.Equal([bia.Id, true], await ana.NextAsync("ViewerChanged"));
        await bia.Connection.InvokeAsync("WatchStream", ana.Id, false);
        Assert.Equal([bia.Id, false], await ana.NextAsync("ViewerChanged"));
        await bia.Connection.InvokeAsync("WatchStream", caio.Id, true);
        Assert.Equal([bia.Id, true], await caio.NextAsync("ViewerChanged"));

        // Assistir a si mesmo, alguém de outro canal ou um id qualquer não avisa ninguém.
        await ana.Connection.InvokeAsync("WatchStream", ana.Id, true);
        await other.Connection.InvokeAsync("StartStream", "screen");
        await bia.Connection.InvokeAsync("WatchStream", other.Id, true);
        await bia.Connection.InvokeAsync("WatchStream", "nao-existe", true);
        await bia.Connection.InvokeAsync("WatchStream", "", true);

        Assert.False(ana.HasPending("ViewerChanged"));
        Assert.False(caio.HasPending("ViewerChanged"));
        Assert.False(other.HasPending("ViewerChanged"));
        Assert.False(bia.HasPending("ViewerChanged"));
    }

    [Fact]
    public async Task Watching_requires_being_in_a_channel()
    {
        var ana = await ConnectAsync("Ana");
        await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync("WatchStream", "x", true));
    }

    [Fact]
    public async Task Chat_messages_reach_who_opened_the_chat_and_build_the_history()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        var other = await ConnectAsync("Outro");
        var channel = await ChannelAsync();
        await ana.OpenChatAsync(channel);
        await bia.OpenChatAsync(channel);
        await other.OpenChatAsync(await OtherChannelAsync());

        var sent = await ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "  oi\r\nbia  ");
        Assert.Equal("oi\nbia", sent.Text);
        Assert.Equal("Ana", sent.AuthorName);
        Assert.Equal(ana.Id, sent.AuthorConnectionId);

        var received = (ChatMessageDto)(await bia.NextAsync("ChatMessage"))[0]!;
        Assert.Equal(sent.Id, received.Id);
        Assert.False(other.HasPending("ChatMessage"));

        // "Digitando" vai com o nome: quem só abriu o chat não conhece os participantes da chamada.
        await bia.Connection.InvokeAsync("Typing");
        Assert.Equal([bia.Id, "Bia"], await ana.NextAsync("UserTyping"));

        // Quem abre depois vê o histórico (sem connectionId do autor).
        var caio = await ConnectAsync("Caio");
        await caio.OpenChatAsync(channel);
        var history = await caio.Connection.InvokeAsync<ChatHistoryDto>("GetChatHistory", (long?)null);
        var message = Assert.Single(history.Messages);
        Assert.Equal(("oi\nbia", (string?)null), (message.Text, message.AuthorConnectionId));
        Assert.False(history.HasMore);
    }

    [Fact]
    public async Task Chat_is_independent_of_the_call()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        var callChannel = await ChannelAsync();
        var chatChannel = await OtherChannelAsync();

        // Ana está na chamada de um canal e lê o chat de outro; Bia só lê o chat (sem chamada).
        await ana.JoinAsync(callChannel);
        await ana.OpenChatAsync(chatChannel);
        await bia.OpenChatAsync(chatChannel);

        await ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "oi");
        Assert.Equal("oi", ((ChatMessageDto)(await bia.NextAsync("ChatMessage"))[0]!).Text);

        // Sair da chamada não fecha o chat.
        await ana.Connection.InvokeAsync("LeaveChannel");
        await ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "ainda aqui");
        Assert.Equal("ainda aqui", ((ChatMessageDto)(await bia.NextAsync("ChatMessage"))[0]!).Text);

        // Entrar na chamada não abre chat nenhum.
        var caio = await ConnectAsync("Caio");
        await caio.JoinAsync(callChannel);
        await Assert.ThrowsAsync<HubException>(() => caio.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "oi"));
    }

    [Fact]
    public async Task Switching_or_closing_the_chat_stops_the_previous_one()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        var first = await ChannelAsync();
        var second = await OtherChannelAsync();
        await ana.OpenChatAsync(first);
        await bia.OpenChatAsync(first);

        await bia.OpenChatAsync(second);
        await ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "no primeiro");
        Assert.Equal("no primeiro", ((ChatMessageDto)(await ana.NextAsync("ChatMessage"))[0]!).Text); // o eco para quem enviou
        Assert.False(bia.HasPending("ChatMessage"));

        // Reabrir o mesmo chat não tira do grupo.
        await ana.OpenChatAsync(second);
        await ana.OpenChatAsync(second);
        await bia.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "no segundo");
        Assert.Equal("no segundo", ((ChatMessageDto)(await ana.NextAsync("ChatMessage"))[0]!).Text);

        await ana.Connection.InvokeAsync("CloseChat");
        await bia.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "fechou");
        Assert.False(ana.HasPending("ChatMessage"));
        await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "oi"));
    }

    [Fact]
    public async Task Opening_a_chat_requires_a_channel_of_a_server_you_belong_to()
    {
        var channel = await ChannelAsync();
        var outsider = await ConnectAsync("Fora", joinServer: false);

        await Assert.ThrowsAsync<HubException>(() => outsider.OpenChatAsync(channel));
        await Assert.ThrowsAsync<HubException>(() => outsider.OpenChatAsync(Guid.NewGuid().ToString()));
        await Assert.ThrowsAsync<HubException>(() => outsider.OpenChatAsync("nao-e-guid"));
        await Assert.ThrowsAsync<HubException>(() => outsider.Connection.InvokeAsync<ChatHistoryDto>("GetChatHistory", (long?)null));

        // Quem não pôde abrir também não recebe as mensagens do canal.
        var ana = await ConnectAsync("Ana");
        await ana.OpenChatAsync(channel);
        await ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "segredo");
        Assert.False(outsider.HasPending("ChatMessage"));
    }

    [Fact]
    public async Task Chat_validates_text_and_limits_the_rate()
    {
        var ana = await ConnectAsync("Ana");
        await ana.OpenChatAsync(await ChannelAsync());

        await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "   "));
        await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", new string('a', 2001)));
        await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "a\u0007b"));

        for (var i = 0; i < 5; i++)
        {
            await ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", $"m{i}");
        }

        var ex = await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "m6"));
        Assert.Contains("rápido demais", ex.Message);
    }

    [Fact]
    public async Task Chat_requires_an_open_chat()
    {
        var ana = await ConnectAsync("Ana");
        await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "oi"));
        await Assert.ThrowsAsync<HubException>(() => ana.Connection.InvokeAsync<ChatHistoryDto>("GetChatHistory", (long?)null));
    }

    [Fact]
    public async Task Leaving_the_server_kicks_from_the_call_and_the_chat_once_per_connection()
    {
        var ana = await ConnectAsync("Ana");
        var (bia, biaSession) = await ConnectWithSessionAsync("Bia");
        var channel = await ChannelAsync();
        await ana.JoinAsync(channel);
        await ana.OpenChatAsync(channel);
        await bia.JoinAsync(channel);
        await bia.OpenChatAsync(channel);
        var biaId = bia.Id;

        // Outra aba da Bia: só com o chat aberto, sem chamada.
        var biaTab = await ConnectSessionAsync(biaSession);
        await biaTab.OpenChatAsync(channel);

        (await biaSession.Client.PostAsync($"/api/servers/{_server!.Id}/leave", null)).EnsureSuccessStatusCode();

        Assert.Equal(["Você saiu do servidor.", true, true], await bia.NextAsync("Kicked"));
        Assert.Equal(["Você saiu do servidor.", false, true], await biaTab.NextAsync("Kicked"));
        Assert.Equal([biaId], await ana.NextAsync("UserLeft"));
        Assert.False(bia.HasPending("Kicked"));

        await Assert.ThrowsAsync<HubException>(() => bia.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "oi"));
        await Assert.ThrowsAsync<HubException>(() => biaTab.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "oi"));
        await Assert.ThrowsAsync<HubException>(() => biaTab.OpenChatAsync(channel));

        await ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "tchau");
        Assert.False(bia.HasPending("ChatMessage"));
        Assert.False(biaTab.HasPending("ChatMessage"));
    }

    [Fact]
    public async Task Deleting_a_channel_notifies_the_call_and_the_chat()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        var channel = await OtherChannelAsync();
        await ana.JoinAsync(channel);
        await bia.OpenChatAsync(channel);

        var response = await _owner!.Client.DeleteAsync($"/api/servers/{_server!.Id}/channels/{channel}");
        response.EnsureSuccessStatusCode();

        Assert.Equal([channel], await ana.NextAsync("ChannelDeleted"));
        Assert.Equal([channel], await bia.NextAsync("ChannelDeleted"));
        await Assert.ThrowsAsync<HubException>(() => bia.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "oi"));
    }

    [Fact]
    public async Task Leaving_a_server_keeps_the_call_of_another_server()
    {
        var ana = await ConnectAsync("Ana");
        var (bia, biaSession) = await ConnectWithSessionAsync("Bia");
        var channelA = await ChannelAsync();
        var (channelB, inviteB, serverB) = await SecondServerAsync();
        (await biaSession.Client.PostAsync($"/api/invites/{inviteB}/accept", null)).EnsureSuccessStatusCode();
        await ana.JoinAsync(channelA);
        await bia.JoinAsync(channelA);       // chamada no servidor A
        await bia.OpenChatAsync(channelB);   // e, na mesma aba, o chat do servidor B

        (await biaSession.Client.PostAsync($"/api/servers/{serverB}/leave", null)).EnsureSuccessStatusCode();

        // Sai só do chat do B; a chamada no A continua.
        Assert.Equal(["Você saiu do servidor.", false, true], await bia.NextAsync("Kicked"));
        Assert.False(ana.HasPending("UserLeft"));
        await bia.Connection.InvokeAsync("SetMuted", true);
        Assert.Equal([bia.Id, true], await ana.NextAsync("UserMuted"));
        await Assert.ThrowsAsync<HubException>(() => bia.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "oi"));
    }

    [Fact]
    public async Task Refused_chat_keeps_the_chat_that_was_open()
    {
        var ana = await ConnectAsync("Ana");
        var bia = await ConnectAsync("Bia");
        var channel = await ChannelAsync();
        await ana.OpenChatAsync(channel);
        await bia.OpenChatAsync(channel);
        var (otherChannel, _, _) = await SecondServerAsync(); // Ana não é membro

        var ex = await Assert.ThrowsAsync<HubException>(() => ana.OpenChatAsync(otherChannel));
        Assert.Contains("Canal não encontrado", ex.Message);

        // O chat que a Ana lia continua aberto: envia e recebe.
        await ana.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "ainda aqui");
        Assert.Equal("ainda aqui", ((ChatMessageDto)(await bia.NextAsync("ChatMessage"))[0]!).Text);
        await bia.Connection.InvokeAsync<ChatMessageDto>("SendChatMessage", "oi Ana");
        await ana.NextAsync("ChatMessage"); // a própria mensagem
        Assert.Equal("oi Ana", ((ChatMessageDto)(await ana.NextAsync("ChatMessage"))[0]!).Text);
    }

    // ---- infraestrutura --------------------------------------------------

    /// <summary>Outro servidor, de outro dono: canal padrão, convite sem limite e o id do servidor.</summary>
    private async Task<(string Channel, string Invite, Guid Server)> SecondServerAsync()
    {
        var owner = await db.RegisterSessionAsync("Dono B");
        var response = await owner.Client.PostAsJsonAsync("/api/servers", new NameRequest("Servidor B"));
        var server = (await response.Content.ReadFromJsonAsync<ServerDto>())!;
        var invite = await owner.Client.PostAsJsonAsync($"/api/servers/{server.Id}/invites", new CreateInviteRequest(30, null));
        return (server.Channels[0].Id.ToString(), (await invite.Content.ReadFromJsonAsync<ServerInviteDto>())!.Code, server.Id);
    }

    /// <summary>Canal padrão de um servidor criado por um dono próprio do teste.</summary>
    private async Task<string> ChannelAsync() => (await ServerAsync()).Channels[0].Id.ToString();

    private async Task<string> OtherChannelAsync()
    {
        var server = await ServerAsync();
        var response = await _owner!.Client.PostAsJsonAsync($"/api/servers/{server.Id}/channels", new NameRequest($"c{Guid.NewGuid():N}"[..10]));
        return (await response.Content.ReadFromJsonAsync<ChannelDto>())!.Id.ToString();
    }

    private async Task<ServerDto> ServerAsync()
    {
        if (_server is null)
        {
            _owner = await db.RegisterSessionAsync("Dono");
            var response = await _owner.Client.PostAsJsonAsync("/api/servers", new NameRequest("Servidor"));
            _server = (await response.Content.ReadFromJsonAsync<ServerDto>())!;
            // Convite sem limite de usos: alguns testes põem muita gente no servidor.
            var invite = await _owner.Client.PostAsJsonAsync($"/api/servers/{_server.Id}/invites", new CreateInviteRequest(30, null));
            _invite = (await invite.Content.ReadFromJsonAsync<ServerInviteDto>())!.Code;
        }

        return _server;
    }

    /// <summary>Cadastra um usuário com esse nome, entra no servidor (por convite) e conecta no hub com o cookie dele.</summary>
    private async Task<TestClient> ConnectAsync(string name, bool joinServer = true) =>
        (await ConnectWithSessionAsync(name, joinServer)).Client;

    private async Task<(TestClient Client, TestSession Session)> ConnectWithSessionAsync(string name, bool joinServer = true)
    {
        var session = await db.RegisterSessionAsync(name);
        if (joinServer)
        {
            var server = await ServerAsync();
            (await session.Client.PostAsync($"/api/invites/{_invite}/accept", null)).EnsureSuccessStatusCode();
        }

        return (await ConnectSessionAsync(session), session);
    }

    /// <summary>Mais uma conexão (outra aba) com a sessão de um usuário já cadastrado.</summary>
    private async Task<TestClient> ConnectSessionAsync(TestSession session)
    {
        var testServer = db.Factory.Server;
        var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(testServer.BaseAddress, VoiceHub.Path), options =>
            {
                options.Transports = HttpTransportType.LongPolling;
                options.HttpMessageHandlerFactory = _ => testServer.CreateHandler();
                options.Headers["Cookie"] = session.Cookie;
            })
            .Build();

        var client = new TestClient(connection);
        await connection.StartAsync();
        _clients.Add(client);
        return client;
    }

    public async ValueTask DisposeAsync()
    {
        foreach (var client in _clients)
        {
            await client.Connection.DisposeAsync();
        }
    }

    private sealed class TestClient
    {
        private readonly Dictionary<string, Channel<object?[]>> _events = [];

        public TestClient(HubConnection connection)
        {
            Connection = connection;
            Listen("UserJoined", typeof(string), typeof(string));
            Listen("UserLeft", typeof(string));
            Listen("UserMuted", typeof(string), typeof(bool));
            Listen("StreamStarted", typeof(string), typeof(string), typeof(string));
            Listen("StreamStopped", typeof(string), typeof(string));
            Listen("ChannelDeleted", typeof(string));
            Listen("Kicked", typeof(string), typeof(bool), typeof(bool));
            Listen("ViewerChanged", typeof(string), typeof(bool));
            Listen("ChatMessage", typeof(ChatMessageDto));
            Listen("UserTyping", typeof(string), typeof(string));
            Listen("ReceiveOffer", typeof(string), typeof(SessionDescriptionDto));
            Listen("ReceiveAnswer", typeof(string), typeof(SessionDescriptionDto));
            Listen("ReceiveIceCandidate", typeof(string), typeof(IceCandidateDto));
        }

        public HubConnection Connection { get; }
        public string Id => Connection.ConnectionId!;

        public async Task<IReadOnlyList<ParticipantDto>> JoinAsync(string channelId) =>
            (await Connection.InvokeAsync<JoinChannelResultDto>("JoinChannel", channelId)).Participants;

        public Task OpenChatAsync(string channelId) => Connection.InvokeAsync("OpenChat", channelId);

        public async Task<object?[]> NextAsync(string method)
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            return await _events[method].Reader.ReadAsync(timeout.Token);
        }

        /// <summary>Chegou algum evento desse tipo ainda não lido? (Espera um pouco antes de responder.)</summary>
        public bool HasPending(string method)
        {
            Thread.Sleep(200);
            return _events[method].Reader.TryPeek(out _);
        }

        private void Listen(string method, params Type[] types)
        {
            var channel = Channel.CreateUnbounded<object?[]>();
            _events[method] = channel;
            Connection.On(method, types, args =>
            {
                channel.Writer.TryWrite(args);
                return Task.CompletedTask;
            });
        }
    }
}
