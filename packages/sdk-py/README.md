# ai-gateway-sdk

A small Python helper for the AI gateway. It uses only the standard library. It needs Python 3.10 or newer.

## Install

```sh
pip install ai-gateway-sdk
```

To use it with the official `openai` package, add the extra:

```sh
pip install "ai-gateway-sdk[openai]"
```

The helper never imports `openai` itself.

## The native call

Get a token with `gw token`, or use a long-lived one. Then call `run`.

```python
from ai_gateway import Gateway, GatewayError

gw = Gateway("https://gateway.example.com", "gw_...")

try:
    answer = gw.run(
        namespace="billing.invoice-summary",
        tier="fast-cheap",
        messages=[{"role": "user", "content": "Summarize this invoice."}],
        purpose="invoice summary",
    )
    print(answer.text)
    print(answer.model, answer.provider, answer.usage)
except GatewayError as e:
    print(e.code, e.message, e.fix, e.status)
```

Set `tier` or `model`, not both. Each call gets a new `request_id`. Pass `request_id=` to set your own.
Other options: `max_output_tokens`, `temperature`, `metadata`.

The token can also be a function. It is called on every request, so it can return a fresh token:

```python
gw = Gateway("https://gateway.example.com", lambda: read_my_token())
```

To list what you can use:

```python
gw.models()
gw.tiers()                          # or gw.tiers("billing.invoice-summary")
```

## Streaming

`stream` returns an object you loop over. Each item is a piece of text. `usage` is filled in after the last piece.

```python
stream = gw.stream(
    namespace="billing.invoice-summary",
    tier="fast-cheap",
    messages=[{"role": "user", "content": "Write a short note."}],
)
for piece in stream:
    print(piece, end="", flush=True)
print(stream.usage)
```

If the provider fails in the middle of the stream, the loop raises `GatewayError` with code `provider_error`.

## With the official `openai` package

The gateway also speaks the OpenAI chat format. Build the client from `openai_kwargs`:

```python
from openai import OpenAI
from ai_gateway import Gateway

gw = Gateway("https://gateway.example.com", "gw_...")
client = OpenAI(**gw.openai_kwargs("billing.invoice-summary", tier="fast-cheap", purpose="demo"))

reply = gw.chat(client, model="any", messages=[{"role": "user", "content": "Hi"}])
print(reply.choices[0].message.content)
```

`gw.chat` adds a new `X-GW-Request-Id` header to each call. The gateway needs one per call. Your own `extra_headers` are kept.

When a tier is set, the gateway ignores `model`, but the `openai` package still wants one. Any text works.
Without a tier, pass a real model name.

If your token is a function, `openai_kwargs` reads it once. Build the client again when the token expires.

## Redirects

The helper does not follow redirects. If the gateway address answers with a redirect, it raises `GatewayError` with code `redirect` and sends the token nowhere. Use the final address (for example the `https://` one) as the base URL.

## Tests

```sh
python3 -m unittest discover -s tests
```

The tests use a fake server on 127.0.0.1. They need no network.
