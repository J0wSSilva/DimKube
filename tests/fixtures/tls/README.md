# Certificados sintéticos de teste

CA e certificados exclusivos dos testes em loopback. `server-key.pem` é uma
chave privada sintética publicada como fixture, sem uso em sistemas reais. Nunca reutilizar em ambiente.
A chave privada da CA foi descartada após assinar os certificados.

- `server.pem`: SAN `dimkube.test`, validade de 01/01/2020 a 01/01/2120.
- `expired.pem`: mesmo SAN e chave, validade de 01/01/2020 a 01/01/2021.
- `ca.pem`: CA sintética confiada apenas nas configurações de teste.

Os testes leem esses arquivos diretamente; não precisam de OpenSSL instalado.
