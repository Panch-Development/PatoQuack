using Microsoft.Extensions.Options;
using PatoQuack.Domain.Abstractions;
using PatoQuack.Domain.Channels;
using PatoQuack.Domain.Chat;
using PatoQuack.Domain.Servers;
using PatoQuack.Domain.Users;

namespace PatoQuack.Application.Chat;

public sealed class ChatService(
    ChatSubscriptions subscriptions,
    IVoiceChannelRepository channels,
    IServerRepository servers,
    IUserRepository users,
    IChatMessageRepository messages,
    IUnitOfWork unitOfWork,
    ChatRateLimiter limiter,
    IOptions<ChatOptions> options,
    TimeProvider timeProvider) : IChatService
{
    public int MaxMessageLength => options.Value.MaxMessageLength;

    public async Task<ChatOpenResult> OpenAsync(string connectionId, Guid userId, Guid channelId, CancellationToken cancellationToken = default)
    {
        var channel = await channels.GetByIdAsync(channelId, cancellationToken);
        var user = channel is null ? null : await users.GetByIdAsync(userId, cancellationToken);
        if (channel is null || user is null)
        {
            return new ChatOpenResult(ChatOpenStatus.NotFound);
        }

        // Recusa comum (não é membro): nada muda, e o chat que a conexão já lia continua aberto.
        if (!await CanAsync(userId, channel.ServerId, ServerPermission.ViewChannels, cancellationToken))
        {
            return new ChatOpenResult(ChatOpenStatus.NotFound);
        }

        var subscription = new ChatSubscription(connectionId, userId, user.Name, channel.ServerId, channel.Id);
        var previous = subscriptions.Set(subscription);

        // Confere de novo depois de assinar: se a pessoa saiu do servidor no meio, a remoção (que lista
        // as assinaturas) pode ter passado antes da nossa; aí desfazemos.
        if (!await CanAsync(userId, channel.ServerId, ServerPermission.ViewChannels, cancellationToken))
        {
            subscriptions.RemoveIf(connectionId, channel.Id);
            return new ChatOpenResult(ChatOpenStatus.NotFound, Previous: previous);
        }

        return new ChatOpenResult(ChatOpenStatus.Opened, subscription, previous);
    }

    public ChatSubscription? Close(string connectionId) => subscriptions.Remove(connectionId);

    public bool IsReading(string connectionId, Guid channelId) => subscriptions.Get(connectionId)?.ChannelId == channelId;

    public IReadOnlyList<string> ListConnections(Guid userId, Guid serverId) => subscriptions.ListConnections(userId, serverId);

    public IReadOnlyList<ChatSubscription> CloseChannels(IReadOnlyCollection<Guid> channelIds) => subscriptions.RemoveChannels(channelIds);

    public async Task<ChatSendResult> SendAsync(string connectionId, string? text, CancellationToken cancellationToken = default)
    {
        var self = subscriptions.Get(connectionId);
        if (self is null)
        {
            return new ChatSendResult(ChatSendStatus.NoChatOpen);
        }

        if (!await CanAsync(self.UserId, self.ServerId, ServerPermission.SendMessages, cancellationToken))
        {
            return new ChatSendResult(ChatSendStatus.NotAllowed);
        }

        switch (ChatText.Normalize(text, MaxMessageLength, out var normalized))
        {
            case ChatTextProblem.Empty: return new ChatSendResult(ChatSendStatus.Empty);
            case ChatTextProblem.TooLong: return new ChatSendResult(ChatSendStatus.TooLong);
            case ChatTextProblem.InvalidCharacters: return new ChatSendResult(ChatSendStatus.InvalidCharacters);
        }

        if (!limiter.TryAcquireMessage(connectionId))
        {
            return new ChatSendResult(ChatSendStatus.TooFast);
        }

        var message = new ChatMessage(self.ChannelId, self.UserId, self.UserName, normalized, timeProvider.GetUtcNow());
        await messages.AddAsync(message, cancellationToken);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return new ChatSendResult(ChatSendStatus.Sent, message);
    }

    public async Task<ChatHistoryPage?> GetHistoryAsync(string connectionId, long? beforeId, CancellationToken cancellationToken = default)
    {
        var self = subscriptions.Get(connectionId);
        if (self is null || !await CanAsync(self.UserId, self.ServerId, ServerPermission.ViewChannels, cancellationToken))
        {
            return null;
        }

        var pageSize = options.Value.HistoryPageSize;
        // Pede uma a mais só para saber se ainda há mensagens antigas.
        var page = await messages.ListRecentAsync(self.ChannelId, pageSize + 1, beforeId, cancellationToken);
        var hasMore = page.Count > pageSize;
        return new ChatHistoryPage(hasMore ? page.Skip(1).ToList() : page, hasMore);
    }

    public ChatSubscription? TryTyping(string connectionId)
    {
        var self = subscriptions.Get(connectionId);
        return self is not null && limiter.TryAcquireTyping(connectionId) ? self : null;
    }

    public void Forget(string connectionId)
    {
        subscriptions.Remove(connectionId);
        limiter.Forget(connectionId);
    }

    public Task<int> DeleteExpiredAsync(CancellationToken cancellationToken = default)
    {
        var days = options.Value.RetentionDays;
        return days <= 0
            ? Task.FromResult(0)
            : messages.DeleteOlderThanAsync(timeProvider.GetUtcNow().AddDays(-days), cancellationToken);
    }

    private async Task<bool> CanAsync(Guid userId, Guid serverId, ServerPermission permission, CancellationToken cancellationToken)
    {
        var server = await servers.GetByIdAsync(serverId, cancellationToken);
        if (server is null)
        {
            return false;
        }

        var isMember = server.IsOwner(userId) || await servers.IsMemberAsync(server.Id, userId, cancellationToken);
        return ServerPermissions.For(server, userId, isMember).HasFlag(permission);
    }
}
