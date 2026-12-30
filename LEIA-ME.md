# Ponte do Cova Rasa

Servidor pequeno em Node com WebSocket, sem nenhum pacote para instalar. Ele cria o código da sala e repassa as mensagens. A partida é calculada no jogo de quem criou a sala, então as regras existem num lugar só.

## Publicar na Render

1. Crie um repositório novo no GitHub só com `ponte.js`, `package.json` e `render.yaml`. O jogo não precisa ir junto.
2. Na Render, escolha **New > Blueprint** e aponte para esse repositório. O `render.yaml` já pede Node, plano grátis e região Virginia.
   Se preferir **New > Web Service**: Build Command `true`, Start Command `node ponte.js`, Instance Type Free, Region Virginia.
3. Quando terminar, abra o endereço que ela der. Deve aparecer `Cova Rasa: ponte ligada, 0 sala(s).`
4. No jogo: **Jogar com amigos > Servidor próprio**, cole o endereço `https://…` e salve. Só quem cria a sala precisa disso.
5. Crie a sala e mande o convite copiado pelo jogo.

Para todo mundo entrar só com o código, coloque o endereço em `dados/rede.json` e gere os pacotes de novo.

## Rodar neste computador

```bash
node ponte.js 8080
```

## Limites

- Se quem criou a sala fechar o jogo, a partida acaba para todos.
- Se a ponte reiniciar, quem criou continua jogando e a sala volta com o mesmo código. Os convidados tentam voltar por 19 segundos.
- Cada convidado gasta cerca de 42 KB por segundo de saída.
- Até 40 salas, 8 convidados por sala e 60 conexões por endereço.

## Mensagens

Primeira mensagem, em JSON: `{"tipo":"hospedar","ponte":1}` abre uma sala, `{"tipo":"entrar","codigo":"…"}` entra nela. A ponte responde `{"tipo":"hospedada","codigo","chave"}`. A chave permite retomar o mesmo código depois de uma queda.

| Sentido | Formato |
|---|---|
| Ponte para o dono | `E` + vaga (entrou), `M` + vaga + conteúdo, `S` + vaga + código (saiu) |
| Dono para a ponte | quantidade (+128 se pode ser descartada) + vagas + conteúdo |
| Dono para a ponte | `0` + `X` + vaga + código derruba alguém, `0` + `P` mostra que a sala está viva |

Conteúdo que começa com `Z` está comprimido: 4 bytes com o tamanho original e o resto em zstd.

## Testes

```bash
python3 testar.py 127.0.0.1 8080
```

`testes/ponte_node.gd` testa o jogo com a ponte. `testes/expedicao_rede.gd` com `COVA_PONTE=http://…` joga uma partida inteira de cinco pessoas por ela.
