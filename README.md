# PatoQuack — voz

MVP de chat de **voz** em tempo real no navegador, estilo Discord. Cada pessoa entra numa sala e
conversa com as outras por WebRTC em malha P2P. O servidor ASP.NET Core (.NET 10) só faz a
**sinalização** via SignalR: ele nunca transporta áudio.

## Como rodar

Pré-requisito: .NET 10 SDK.

```bash
dotnet run --project src/PatoQuack.Server
```

Abra http://localhost:5003, digite um nome e uma sala e clique em **Entrar na voz**.

### Testar com duas abas

1. Abra http://localhost:5003 em duas abas (ou `http://localhost:5003/?sala=teste` nas duas).
2. Use nomes diferentes e a mesma sala nas duas.
3. Permita o microfone. Cada aba deve mostrar a outra como **conectado**, e o avatar fica com um
   anel verde quando alguém fala.
4. Use fone de ouvido: com as duas abas na mesma máquina, o som de uma volta no microfone da outra.

### HTTPS (para testar a partir de outro dispositivo na rede)

O navegador só libera o microfone em **HTTPS ou localhost**. Para acessar de outro computador ou
do celular:

```bash
dotnet dev-certs https --trust
dotnet run --project src/PatoQuack.Server --launch-profile https
```

Isso sobe em https://localhost:7087. Para acessar de outro aparelho, é preciso um certificado
válido para o IP/host da máquina, ou um túnel HTTPS (ngrok, Cloudflare Tunnel, dev tunnels do VS).

### Testes

```bash
dotnet test
```

- `Rooms/InMemoryRoomRegistryTests`: capacidade, isolamento entre salas, mute e concorrência
  (200 entradas simultâneas nunca passam do limite).
- `Voice/VoiceHubTests`: integração com servidor em memória e clientes SignalR reais
  (repasse de offer/answer/ICE, bloqueio entre salas, limite de 8, validação, assistir sob demanda, saída e desconexão).

O áudio em si (WebRTC) não tem teste automatizado: valide com o roteiro das duas abas acima.

## Estrutura

```
PatoQuack.slnx
src/PatoQuack.Server/
  Program.cs                    DI, SignalR, arquivos estáticos
  Rooms/
    IRoomRegistry.cs            contrato do registro de salas (async, pronto para Redis)
    InMemoryRoomRegistry.cs     implementação com ConcurrentDictionary + lock por sala
    Participant.cs
  Voice/
    VoiceHub.cs                 hub de sinalização em /hubs/voice
    VoiceContracts.cs           IVoiceClient (eventos do cliente), DTOs, VoiceOptions
    VoiceInput.cs               validação de sala, nome, SDP e ICE
  wwwroot/
    index.html, css/app.css
    js/config.js                STUN/TURN, constraints de áudio, limiar de "falando"
    js/signaling.js             wrapper do HubConnection (nomes dos métodos do hub)
    js/mesh.js                  MeshVoiceSession: uma RTCPeerConnection por participante
    js/speaking.js              indicador de "falando" com AnalyserNode
    js/app.js                   UI e orquestração
tests/PatoQuack.Server.Tests/
```

## Fluxo de sinalização

```mermaid
sequenceDiagram
    participant A as Ana (já na sala)
    participant S as Servidor (VoiceHub)
    participant B as Bia (acabou de entrar)

    B->>S: JoinRoom("geral", "Bia")
    S->>A: UserJoined(idBia, "Bia")
    S-->>B: [ { idAna, "Ana", muted } ]

    Note over B: Bia entrou, então ela inicia
    B->>S: SendOffer(idAna, offer)
    S->>A: ReceiveOffer(idBia, offer)
    A->>S: SendAnswer(idBia, answer)
    S->>B: ReceiveAnswer(idAna, answer)

    par ICE nos dois sentidos
        A->>S: SendIceCandidate(idBia, c)
        S->>B: ReceiveIceCandidate(idAna, c)
    and
        B->>S: SendIceCandidate(idAna, c)
        S->>A: ReceiveIceCandidate(idBia, c)
    end

    Note over A,B: Áudio flui direto entre os navegadores (P2P)

    B->>S: LeaveRoom() ou desconexão
    S->>A: UserLeft(idBia)
```

Regras importantes:

- **Quem entra é quem manda as offers.** Quem já estava só responde. Isso evita o *glare*
  (os dois lados mandando offer ao mesmo tempo). Por isso o cliente não cria a conexão no
  `UserJoined`, só quando recebe a offer.
- **ICE candidates que chegam cedo** (antes da `remoteDescription`, ou antes de existir a conexão)
  ficam numa fila e são aplicados depois do `setRemoteDescription`.
- **Sinalização só dentro da sala.** `SendOffer`, `SendAnswer` e `SendIceCandidate` lançam
  `HubException` se o destino não estiver na mesma sala de quem envia.
- **Entrada atômica.** A checagem do limite de 8 e a inserção acontecem sob um lock por sala. O
  cliente entra no grupo SignalR *antes* de aparecer no registro, para que duas entradas
  simultâneas não percam o `UserJoined` uma da outra.
- **Mute** desliga a track local (`track.enabled = false`, sem renegociar) e avisa a sala com
  `UserMuted`.
- **Reconexão.** O SignalR usa `withAutomaticReconnect()`. Ao reconectar, o `connectionId` muda e o
  servidor já tirou a conexão antiga da sala, então o cliente fecha as peer connections, entra de
  novo e refaz as offers.
- **Falha de conexão.** Se uma peer connection vai para `failed`, quem iniciou tenta um ICE restart
  uma vez. Se falhar de novo, a UI avisa que provavelmente falta um servidor TURN.

## Transmissão de vídeo (câmera e tela)

Qualquer pessoa da sala pode transmitir a câmera, a tela ou as duas ao mesmo tempo, e várias pessoas
podem transmitir juntas. Para quem assiste, câmera e tela são **uma transmissão só**: um bloco por
pessoa, com a tela ocupando o bloco e a câmera pequena num canto, por cima. Cada pessoa arrasta a
câmera para o canto que preferir (fica salvo no navegador). Um **Assistir** liga as duas.

- **Servidor.** O registro guarda, por participante, se transmite câmera e/ou tela.
  `StartStream(kind)` / `StopStream(kind)` (`"camera"` ou `"screen"`) avisam a sala com
  `StreamStarted(connId, nome, kind)` / `StreamStopped(connId, kind)`. `WatchStream(connId, bool)`
  avisa só aquela pessoa (`ViewerChanged`). Sair ou cair encerra tudo. `JoinRoom` devolve os
  participantes com o que cada um transmite.
- **Cliente.** Toda `RTCPeerConnection` nasce com **dois** transceivers de vídeo vazios em
  `sendrecv`, sempre na ordem câmera, tela (`VIDEO_KINDS` em `js/mesh.js`); quem recebe sabe qual é
  qual pela posição. Ligar/desligar é `sender.replaceTrack(track | null)`, sem renegociar, e só para
  quem está assistindo. Fechar o compartilhamento pela barra do navegador também encerra.
- **Bitrate.** Cada resolução tem seu limite (`js/config.js`), e o "Upload máximo" (padrão 10 Mbps)
  é dividido entre quem assiste. Com câmera e tela juntas e sem caber no teto, a tela tem
  prioridade: a câmera fica com ~1/4 do que cabe por pessoa (`perViewerBitrates` em `js/quality.js`).
- **Custo.** Em malha, quem transmite codifica e envia uma cópia para cada pessoa que assiste; com
  câmera e tela, são dois vídeos por pessoa. O painel **Estatísticas da transmissão** mostra quantos
  vídeos estão indo e o que limita a qualidade (CPU ou banda).

Roteiro manual: duas abas na mesma sala; uma liga a tela e depois a câmera, a outra clica no bloco
para assistir e arrasta a câmera para outro canto. Depois a segunda também liga a câmera: cada uma
vê dois blocos.

## Contas

Login com e-mail e senha (ASP.NET Core Identity + EF Core + SQLite em `storage/patoquack.db`,
migrações em `Data/Migrations`, aplicadas ao iniciar). O hub de voz exige login e o nome exibido
vem da conta.

- **Primeiro acesso:** com o banco vazio, o app abre "Primeiro acesso" e cria o **administrador**.
- **Cadastro só por convite:** o convite de um servidor (abaixo) também serve para criar conta.
  Quem se cadastra recebe um e-mail de confirmação e só entra depois de confirmar.
- **Segurança:** senha com 10+ caracteres; 5 erros bloqueiam a conta por 15 min; limite de
  tentativas por IP nas rotas de conta; cookie `HttpOnly`, `SameSite=Lax` (Secure em HTTPS); toda
  chamada que muda estado exige o cabeçalho `X-PatoQuack` (proteção contra requisição forjada);
  "esqueci a senha" e login não revelam se um e-mail tem conta.
- **E-mail:** em desenvolvimento (`Email:Mode = Pickup`) os e-mails são gravados como JSON em
  `storage/mail` — abra o arquivo e copie o link. Em produção use `Email:Mode = Smtp` com
  `Email:Host`, `Email:Port`, `Email:Username`, `Email:From` e a senha em variável de ambiente
  (`Email__Password`). **Configure `App:PublicUrl`** (ex.: `https://patoquack.seudominio.com`):
  sem ele, fora do desenvolvimento, o servidor se recusa a montar links (evita links de
  redefinição de senha forjados pelo cabeçalho Host).
- **Proxy reverso na VPS:** configure os cabeçalhos encaminhados (`X-Forwarded-For`) para o limite
  por IP enxergar o IP real.

## Servidores

Como no Discord: barra de servidores à esquerda, canais na barra lateral. Qualquer pessoa com conta
cria servidores (botão **+**); cada servidor nasce com o canal de voz **Geral** (a chamada e o chat
são por canal). Clique no canal para entrar na chamada; o ícone de chat ao lado dele abre só o chat.

- **Convites:** menu do servidor → *Convidar pessoas*: vale 1, 7 ou 30 dias, para 1, até 10 ou sem
  limite de pessoas (padrão: 7 dias, até 10). O mesmo link serve para quem já tem conta (um clique
  para entrar) e para quem não tem (cadastro). Os usos são contados de forma atômica.
- **Dono:** renomeia e apaga o servidor e vê os convites ativos; qualquer membro convida e vê os
  membros; membros podem sair (o dono não — ele apaga o servidor).
- **Autorização:** entrar no canal, ler e mandar no chat exigem ser membro (conferido no banco a
  cada ação); quem não é membro recebe 404. Ao sair do servidor, ou quando ele é apagado, o
  servidor tira a pessoa da chamada e do chat (não depende do navegador obedecer).

## Chat de texto

Cada canal tem o seu chat, e **não é preciso estar na chamada** para ler e mandar mensagens. Fora
da chamada, o palco mostra o chat do canal (com o botão *Entrar na chamada*). Na chamada, o botão de
chat na barra de controles faz o chat ocupar o palco e os blocos viram miniaturas no topo; clicar
numa miniatura amplia o bloco e recolhe o chat (e o botão faz o inverso).
A conexão com o hub fica ligada enquanto o app está aberto. `OpenChat` escolhe o canal cujo chat a
conexão recebe (um por vez, separado da sala de voz); as mensagens passam pelo hub
(`SendChatMessage`, `GetChatHistory`, `Typing`) e ficam num arquivo
**SQLite** (`ConnectionStrings:App`, padrão `storage/patoquack.db`, fora do git), atrás da interface
`IChatStore` — trocar por PostgreSQL é escrever outra implementação.

- **Histórico:** quem abre o chat recebe as 50 mais recentes; "Carregar mensagens anteriores" busca mais.
- **Retenção:** mensagens com mais de `Chat:RetentionDays` (30) dias são apagadas (ao iniciar e a cada hora).
- **Limites:** até 2.000 caracteres; 5 mensagens a cada 5 s por pessoa; texto sempre exibido como
  texto (nunca HTML); só links `http`/`https` viram clicáveis.
- **Extras:** "Fulano está digitando…", linhas de sistema (entrou, saiu, começou/parou de transmitir —
  geradas no navegador, não guardadas; só quem está na chamada vê) e som para mensagem fora da vista
  (opção no menu ⋯).
- **Privacidade:** qualquer membro do servidor lê o histórico do canal (até a retenção apagar).

## Limitações conhecidas

- **Malha P2P escala mal.** Cada pessoa envia o próprio áudio para todas as outras: com N
  participantes, são N−1 uploads por pessoa. O vídeo só vai para quem clicou em **Assistir**
  (`WatchStream`), dentro de um teto de upload que quem transmite escolhe; ainda assim, quem
  transmite codifica uma cópia por pessoa que assiste. Limite de **8** por sala, configurável em
  `appsettings.json` → `Voice:MaxParticipantsPerRoom`. O painel **Estatísticas da transmissão**
  (menu ⋯) mostra o que está limitando a qualidade (CPU ou banda).
- **Codec de vídeo.** Quem transmite codifica uma cópia por pessoa que assiste, então o app prefere
  H.264 quando há codificador por hardware: se o navegador informar (`powerEfficient`) ou no macOS
  (o Chrome do Mac informa errado). Medido num Mac, 4 pessoas assistindo 720p: ~45% de um núcleo
  com H.264 (VideoToolbox) contra ~95% com VP8. Para comparar, force no console do navegador
  `localStorage.setItem('voz.codec', 'video/VP8')` (ou `'video/H264'`) e recarregue; remova a
  chave para voltar ao automático. O painel de estatísticas mostra o codec e o codificador.
- **Microfone exige HTTPS ou localhost** (`getUserMedia` só existe em contexto seguro).
- **Sem TURN, a conexão pode falhar** em algumas redes (NAT simétrico, firewall corporativo, 4G/CGNAT).
  Só há STUN (`stun:stun.l.google.com:19302`). Há um placeholder de TURN comentado em
  `wwwroot/js/config.js`.
- **Estado em memória.** Reiniciar o servidor derruba todas as salas, e não dá para rodar mais de
  uma instância.
- **Sem autenticação.** Qualquer um escolhe qualquer nome e entra em qualquer sala.

## Próximos passos previstos

**Redis no lugar do `InMemoryRoomRegistry`.** O hub depende só de `IRoomRegistry`, que já é
assíncrona. Basta criar um `RedisRoomRegistry` (por exemplo, um hash por sala e um script Lua para
o "checar limite + inserir" atômico), trocar o registro no `Program.cs` e adicionar o backplane
`AddSignalR().AddStackExchangeRedis(...)` para os grupos funcionarem entre instâncias.

**SFU (ex.: LiveKit) no lugar da malha.** Toda a lógica P2P está em `wwwroot/js/mesh.js`
(`MeshVoiceSession`). Uma `SfuVoiceSession` com os mesmos métodos e eventos (`connectTo`,
`removePeer`, `close`, `onRemoteStream`, `onPeerState`…) substitui a malha em `app.js` sem mexer na
UI. No servidor, `JoinRoom` passaria a emitir o token de acesso do SFU, e os métodos
`SendOffer/SendAnswer/SendIceCandidate` deixariam de ser usados. Presença e mute continuam no hub.

**Angular.** `signaling.js`, `mesh.js` e `speaking.js` não dependem do DOM e viram serviços
injetáveis quase sem mudança. Só `app.js` (UI) precisa ser reescrito como componentes.
