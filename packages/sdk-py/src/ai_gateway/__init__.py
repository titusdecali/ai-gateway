"""Small Python helper for the AI gateway. Standard library only."""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Any, Callable, Iterator, Union

__all__ = ["Gateway", "GatewayError", "RunResult", "Stream"]

# Seconds to wait for the gateway. Model calls can be slow, so the limit is generous.
TIMEOUT_SECONDS = 120

Message = dict[str, Any]
Token = Union[str, Callable[[], str]]


class GatewayError(Exception):
    """An error answer from the gateway: `{ "error": { "code", "message", "fix" } }`."""

    def __init__(self, code: str, message: str, fix: str = "", status: int = 0) -> None:
        super().__init__(f"{code}: {message}" + (f" {fix}" if fix else ""))
        self.code = code
        self.message = message
        self.fix = fix
        self.status = status


@dataclass
class RunResult:
    text: str
    model: str
    provider: str
    usage: dict[str, Any]
    request_id: str
    finish_reason: str | None = None


class Stream:
    """Iterate to get text pieces. `usage` is set after the last piece, None before."""

    def __init__(self, response: Any) -> None:
        self._response = response
        self.usage: dict[str, Any] | None = None

    def __iter__(self) -> Iterator[str]:
        try:
            for raw in self._response:
                line = raw.decode("utf-8").rstrip("\r\n")
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    return
                try:
                    event = json.loads(data)
                except ValueError:
                    continue
                if not isinstance(event, dict):
                    continue
                err = event.get("error")
                if isinstance(err, dict):
                    raise GatewayError(
                        str(err.get("code", "provider_error")),
                        str(err.get("message", "The stream failed.")),
                        str(err.get("fix", "")),
                        502,
                    )
                if isinstance(event.get("usage"), dict):
                    self.usage = event["usage"]
                choices = event.get("choices")
                if isinstance(choices, list) and choices:
                    content = (choices[0].get("delta") or {}).get("content")
                    if isinstance(content, str) and content:
                        yield content
        except OSError as e:
            raise GatewayError("network_error", f"The stream was cut off: {e}", "Try again.", 0) from e
        finally:
            self._response.close()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuses every redirect. urllib would copy the Authorization header to the new address, even on another host."""

    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        raise GatewayError(
            "redirect",
            f"The gateway address answered with a redirect (HTTP {code}). The token was not sent on.",
            "Use the final address of the gateway as the base URL, for example the https:// address.",
            code,
        )


_OPENER = urllib.request.build_opener(_NoRedirect)


class Gateway:
    def __init__(self, base_url: str, token: Token) -> None:
        self.base_url = base_url.rstrip("/")
        self._token = token

    def _bearer(self) -> str:
        return self._token if isinstance(self._token, str) else self._token()

    def _open(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        headers = {
            "Authorization": f"Bearer {self._bearer()}",
            "Accept": "application/json",
            "User-Agent": "ai-gateway-sdk-py",
        }
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base_url + path, data=data, headers=headers, method=method)
        try:
            return _OPENER.open(req, timeout=TIMEOUT_SECONDS)
        except urllib.error.HTTPError as e:
            raise _error_from(e.code, e.read()) from None
        except OSError as e:  # URLError is a subclass of OSError.
            raise GatewayError("network_error", f"Could not reach the gateway: {e}", "Check the base URL and your network.", 0) from e

    def _json(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        with self._open(method, path, body) as res:
            return json.loads(res.read())

    @staticmethod
    def _envelope(
        namespace: str,
        messages: list[Message],
        tier: str | None,
        model: str | None,
        purpose: str | None,
        max_output_tokens: int | None,
        temperature: float | None,
        metadata: dict[str, Any] | None,
        request_id: str | None,
        stream: bool,
    ) -> dict[str, Any]:
        inp: dict[str, Any] = {"messages": messages}
        if max_output_tokens is not None:
            inp["max_output_tokens"] = max_output_tokens
        if temperature is not None:
            inp["temperature"] = temperature
        inp["stream"] = stream
        body: dict[str, Any] = {
            "envelope_version": "1",
            "namespace": namespace,
            "request_id": request_id or str(uuid.uuid4()),
            "input": inp,
        }
        if tier is not None:
            body["tier"] = tier
        if model is not None:
            body["model"] = model
        if purpose is not None:
            body["purpose"] = purpose
        if metadata is not None:
            body["metadata"] = metadata
        return body

    def run(
        self,
        *,
        namespace: str,
        messages: list[Message],
        tier: str | None = None,
        model: str | None = None,
        purpose: str | None = None,
        max_output_tokens: int | None = None,
        temperature: float | None = None,
        metadata: dict[str, Any] | None = None,
        request_id: str | None = None,
    ) -> RunResult:
        """POST /v1/run. Makes a new request id when none is given."""
        body = self._envelope(namespace, messages, tier, model, purpose, max_output_tokens,
                              temperature, metadata, request_id, False)
        out = self._json("POST", "/v1/run", body)
        output = out.get("output") or {}
        return RunResult(
            text=output.get("text", ""),
            model=out.get("model", ""),
            provider=out.get("provider", ""),
            usage=out.get("usage") or {},
            request_id=out.get("request_id", body["request_id"]),
            finish_reason=output.get("finish_reason"),
        )

    def stream(
        self,
        *,
        namespace: str,
        messages: list[Message],
        tier: str | None = None,
        model: str | None = None,
        purpose: str | None = None,
        max_output_tokens: int | None = None,
        temperature: float | None = None,
        metadata: dict[str, Any] | None = None,
        request_id: str | None = None,
    ) -> Stream:
        """POST /v1/run with streaming. Errors before the stream starts are raised here."""
        body = self._envelope(namespace, messages, tier, model, purpose, max_output_tokens,
                              temperature, metadata, request_id, True)
        return Stream(self._open("POST", "/v1/run", body))

    def models(self) -> list[dict[str, Any]]:
        """GET /v1/models: the models this token may use."""
        return self._json("GET", "/v1/models")["data"]

    def tiers(self, namespace: str | None = None) -> list[dict[str, Any]]:
        """GET /v1/tiers: each usable tier, its model, and its fallbacks."""
        query = "?" + urllib.parse.urlencode({"namespace": namespace}) if namespace else ""
        return self._json("GET", "/v1/tiers" + query)["tiers"]

    def openai_kwargs(self, namespace: str, tier: str | None = None, purpose: str | None = None) -> dict[str, Any]:
        """Keyword arguments for `openai.OpenAI(**kwargs)`.

        A token function is called once here. Build the kwargs again when the token expires.
        """
        headers = {"X-GW-Namespace": namespace}
        if tier is not None:
            headers["X-GW-Tier"] = tier
        if purpose is not None:
            headers["X-GW-Purpose"] = purpose
        return {"base_url": self.base_url + "/v1", "api_key": self._bearer(), "default_headers": headers}

    @staticmethod
    def chat(client: Any, **kwargs: Any) -> Any:
        """Calls `client.chat.completions.create` with a new X-GW-Request-Id. Caller headers are kept."""
        extra = dict(kwargs.pop("extra_headers", None) or {})
        extra.setdefault("X-GW-Request-Id", str(uuid.uuid4()))
        return client.chat.completions.create(extra_headers=extra, **kwargs)


def _error_from(status: int, raw: bytes) -> GatewayError:
    try:
        err = json.loads(raw)["error"]
        return GatewayError(str(err["code"]), str(err["message"]), str(err.get("fix", "")), status)
    except (ValueError, KeyError, TypeError):
        return GatewayError("http_error", f"The gateway answered HTTP {status}.", "", status)
