# Importação automática de compras por SMS (iPhone)

## Como funciona
1. No iPhone, crie uma automação pessoal em Atalhos > Automação > Mensagem.
2. Escolha o remetente do banco (ou configure o filtro de texto "COMPRA APROVADA").
3. Marque para executar imediatamente, se essa opção estiver disponível no iOS.
4. Adicione a ação para obter o conteúdo da mensagem recebida e, em seguida, "Obter conteúdo de URL".
5. Use o endereço `https://SEU-DOMINIO/api/sms-import`, método POST, corpo JSON `{"message":"[Mensagem]"}` e cabeçalho `Authorization: Bearer SEU_TOKEN`.
6. Configure o token e o mapa de cartões nas variáveis de ambiente da Vercel.

## Variáveis obrigatórias na Vercel
- `SMS_IMPORT_TOKEN`: segredo aleatório longo, exclusivo para esta integração.
- `SMS_CARD_MAP`: objeto JSON que associa os quatro últimos dígitos do cartão ao UUID da conta de cartão no Contas. Exemplo estrutural: `{"6160":"UUID-DA-CONTA"}`. Use o UUID real exibido no banco; não use número completo do cartão.

## Modo inteligente
- Mensagem no formato Bradesco reconhecido + cartão associado a uma conta de crédito: cria a despesa.
- Formato desconhecido ou cartão sem associação: registra como pendente para revisão (não cria despesa).
- Reenvios idênticos são deduplicados por hash.
- A categoria só é preenchida quando há uma correspondência simples e confiável pelo nome do estabelecimento; caso contrário fica sem categoria.

## Ativação necessária
Execute `database/sms-import.sql` no SQL Editor do Neon antes de usar o endpoint. Depois configure as duas variáveis na Vercel e faça um novo deploy. O iOS não permite que o site leia a caixa de SMS diretamente; a automação do Atalhos é o intermediário.
