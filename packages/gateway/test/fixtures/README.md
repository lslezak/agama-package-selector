`cert.pem` and `key.pem` are a self-signed certificate that only the tests use. The key protects
nothing. Made with:

```sh
openssl req -x509 -newkey rsa:2048 -nodes -days 36500 -subj "/CN=gateway-test" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" -keyout key.pem -out cert.pem
```
