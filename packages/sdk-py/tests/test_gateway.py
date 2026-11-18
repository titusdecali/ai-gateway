import json
import socketserver
import sys
import threading
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from ai_gateway import Gateway, GatewayError  # noqa: E402

SAFE_STREAM_ERROR = (
    'data: {"error":{"code":"provider_error","message":"The provider failed during the stream."}}\n\n'
    "data: [DONE]\n\n"
)


def sse(*events: object) -> bytes:
    return "".join(f"data: {json.dumps(e)}\n\n" for e in events).encode()


class QuietServer(HTTPServer):
    def server_bind(self) -> None:
        # HTTPServer looks up the host name here, which is slow on some machines.
        socketserver.TCPServer.server_bind(self)
        self.server_port = self.server_address[1]


class FakeServer:
    """Records each request and answers with the next queued (status, content-type, body)."""

    def __init__(self) -> None:
        self.requests: list[dict] = []
        self.replies: list[tuple[int, str, bytes]] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def _handle(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                outer.requests.append({
                    "method": self.command,
                    "path": self.path,
                    "headers": {k.lower(): v for k, v in self.headers.items()},
                    "body": json.loads(raw) if raw else None,
                })
                status, ctype, body = outer.replies.pop(0)
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = _handle
            do_POST = _handle

            def log_message(self, *args: object) -> None:
                pass

        self.httpd = QuietServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()

    def reply_json(self, body: object, status: int = 200) -> None:
        self.replies.append((status, "application/json", json.dumps(body).encode()))

    def reply_sse(self, body: bytes) -> None:
        self.replies.append((200, "text/event-stream", body))

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


RUN_ANSWER = {
    "request_id": "r1",
    "model": "m1",
    "provider": "p1",
    "output": {"text": "Hello", "finish_reason": "stop"},
    "usage": {"input_tokens": 3, "output_tokens": 2, "cached_tokens": 0, "cost_usd": 0.001, "cost_source": "catalog"},
}


class GatewayTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.server = FakeServer()
        self.addCleanup(self.server.close)
        self.gw = Gateway(self.server.url, "gw_test")


class RunTests(GatewayTestCase):
    def test_sends_envelope_and_returns_answer(self) -> None:
        self.server.reply_json(RUN_ANSWER)
        out = self.gw.run(
            namespace="billing.summary", tier="fast-cheap",
            messages=[{"role": "user", "content": "hi"}],
            purpose="test", max_output_tokens=50, temperature=0.2,
            metadata={"a": 1}, request_id="req-1",
        )
        req = self.server.requests[0]
        self.assertEqual((req["method"], req["path"]), ("POST", "/v1/run"))
        self.assertEqual(req["headers"]["authorization"], "Bearer gw_test")
        self.assertEqual(req["body"], {
            "envelope_version": "1",
            "namespace": "billing.summary",
            "tier": "fast-cheap",
            "request_id": "req-1",
            "purpose": "test",
            "input": {
                "messages": [{"role": "user", "content": "hi"}],
                "max_output_tokens": 50,
                "temperature": 0.2,
                "stream": False,
            },
            "metadata": {"a": 1},
        })
        self.assertEqual(out.text, "Hello")
        self.assertEqual(out.model, "m1")
        self.assertEqual(out.provider, "p1")
        self.assertEqual(out.request_id, "r1")
        self.assertEqual(out.usage["input_tokens"], 3)

    def test_leaves_out_unset_fields_and_accepts_model(self) -> None:
        self.server.reply_json(RUN_ANSWER)
        self.gw.run(namespace="a", model="some/model", messages=[{"role": "user", "content": "x"}])
        body = self.server.requests[0]["body"]
        self.assertEqual(body["model"], "some/model")
        for key in ("tier", "purpose", "metadata"):
            self.assertNotIn(key, body)
        self.assertEqual(body["input"], {"messages": [{"role": "user", "content": "x"}], "stream": False})

    def test_makes_a_new_request_id_per_call(self) -> None:
        for _ in range(2):
            self.server.reply_json(RUN_ANSWER)
            self.gw.run(namespace="a", tier="fast-cheap", messages=[{"role": "user", "content": "x"}])
        ids = [r["body"]["request_id"] for r in self.server.requests]
        self.assertNotEqual(ids[0], ids[1])
        for i in ids:
            uuid.UUID(i)

    def test_token_function_is_called_per_request(self) -> None:
        tokens = iter(["gw_one", "gw_two"])
        gw = Gateway(self.server.url, lambda: next(tokens))
        for _ in range(2):
            self.server.reply_json(RUN_ANSWER)
            gw.run(namespace="a", tier="fast-cheap", messages=[{"role": "user", "content": "x"}])
        auth = [r["headers"]["authorization"] for r in self.server.requests]
        self.assertEqual(auth, ["Bearer gw_one", "Bearer gw_two"])

    def test_trailing_slash_in_base_url(self) -> None:
        gw = Gateway(self.server.url + "/", "gw_test")
        self.server.reply_json(RUN_ANSWER)
        gw.run(namespace="a", tier="fast-cheap", messages=[{"role": "user", "content": "x"}])
        self.assertEqual(self.server.requests[0]["path"], "/v1/run")


class ErrorTests(GatewayTestCase):
    def test_error_shape_becomes_gateway_error(self) -> None:
        self.server.reply_json(
            {"error": {"code": "budget_exceeded", "message": "Too much.", "fix": "Wait."}}, 429)
        with self.assertRaises(GatewayError) as cm:
            self.gw.run(namespace="a", tier="fast-cheap", messages=[{"role": "user", "content": "x"}])
        e = cm.exception
        self.assertEqual((e.code, e.message, e.fix, e.status), ("budget_exceeded", "Too much.", "Wait.", 429))
        self.assertIn("Too much.", str(e))

    def test_non_json_error_body(self) -> None:
        self.server.replies.append((502, "text/html", b"<html>bad gateway</html>"))
        with self.assertRaises(GatewayError) as cm:
            self.gw.models()
        self.assertEqual(cm.exception.status, 502)
        self.assertEqual(cm.exception.code, "http_error")

    def test_connection_failure(self) -> None:
        port = self.server.httpd.server_address[1]
        self.server.close()
        gw = Gateway(f"http://127.0.0.1:{port}", "gw_test")
        with self.assertRaises(GatewayError) as cm:
            gw.models()
        self.assertEqual((cm.exception.code, cm.exception.status), ("network_error", 0))


class StreamTests(GatewayTestCase):
    def chunk(self, text: str) -> dict:
        return {"choices": [{"delta": {"content": text}}]}

    def test_yields_text_then_usage(self) -> None:
        self.server.reply_sse(
            sse(self.chunk("Hel"), self.chunk("lo"),
                {"choices": [], "usage": {"prompt_tokens": 3, "completion_tokens": 2}})
            + b"data: [DONE]\n\n")
        s = self.gw.stream(namespace="a", tier="fast-cheap", messages=[{"role": "user", "content": "x"}])
        self.assertIsNone(s.usage)
        pieces = list(s)
        self.assertEqual(pieces, ["Hel", "lo"])
        self.assertEqual(s.usage, {"prompt_tokens": 3, "completion_tokens": 2})
        body = self.server.requests[0]["body"]
        self.assertIs(body["input"]["stream"], True)
        self.assertEqual(self.server.requests[0]["path"], "/v1/run")

    def test_safe_error_event_raises(self) -> None:
        self.server.reply_sse(sse(self.chunk("Hi")) + SAFE_STREAM_ERROR.encode())
        s = self.gw.stream(namespace="a", tier="fast-cheap", messages=[{"role": "user", "content": "x"}])
        got: list[str] = []
        with self.assertRaises(GatewayError) as cm:
            for piece in s:
                got.append(piece)
        self.assertEqual(got, ["Hi"])
        self.assertEqual(cm.exception.code, "provider_error")
        self.assertEqual(cm.exception.message, "The provider failed during the stream.")

    def test_error_before_stream_raises_on_call(self) -> None:
        self.server.reply_json({"error": {"code": "token_invalid", "message": "m", "fix": "f"}}, 401)
        with self.assertRaises(GatewayError) as cm:
            self.gw.stream(namespace="a", tier="fast-cheap", messages=[{"role": "user", "content": "x"}])
        self.assertEqual(cm.exception.status, 401)


class DiscoveryTests(GatewayTestCase):
    def test_models(self) -> None:
        self.server.reply_json({"object": "list", "data": [{"id": "m1"}]})
        self.assertEqual(self.gw.models(), [{"id": "m1"}])
        req = self.server.requests[0]
        self.assertEqual((req["method"], req["path"]), ("GET", "/v1/models"))
        self.assertEqual(req["headers"]["authorization"], "Bearer gw_test")

    def test_tiers_with_and_without_namespace(self) -> None:
        tiers = [{"tier": "fast-cheap", "model": "m1", "fallbacks": []}]
        self.server.reply_json({"namespace": None, "tiers": tiers})
        self.server.reply_json({"namespace": "a.b", "tiers": tiers})
        self.assertEqual(self.gw.tiers(), tiers)
        self.assertEqual(self.gw.tiers("a.b"), tiers)
        self.assertEqual(self.server.requests[0]["path"], "/v1/tiers")
        self.assertEqual(self.server.requests[1]["path"], "/v1/tiers?namespace=a.b")


class OpenAITests(GatewayTestCase):
    def test_openai_kwargs(self) -> None:
        kw = self.gw.openai_kwargs("billing.summary", tier="fast-cheap", purpose="demo")
        self.assertEqual(kw["base_url"], self.server.url + "/v1")
        self.assertEqual(kw["api_key"], "gw_test")
        self.assertEqual(kw["default_headers"], {
            "X-GW-Namespace": "billing.summary", "X-GW-Tier": "fast-cheap", "X-GW-Purpose": "demo"})
        self.assertEqual(
            self.gw.openai_kwargs("a")["default_headers"], {"X-GW-Namespace": "a"})

    def test_chat_adds_fresh_request_id_and_keeps_caller_headers(self) -> None:
        calls: list[dict] = []

        class Completions:
            def create(self, **kwargs: object) -> str:
                calls.append(kwargs)
                return "ok"

        class Chat:
            completions = Completions()

        class Client:
            chat = Chat()

        self.assertEqual(self.gw.chat(Client(), model="x", messages=[], extra_headers={"X-Mine": "1"}), "ok")
        self.gw.chat(Client(), model="x", messages=[])
        self.assertEqual(calls[0]["extra_headers"]["X-Mine"], "1")
        ids = [c["extra_headers"]["X-GW-Request-Id"] for c in calls]
        self.assertNotEqual(ids[0], ids[1])
        self.assertEqual(calls[0]["model"], "x")

    def test_importing_the_module_does_not_import_openai(self) -> None:
        self.assertNotIn("openai", sys.modules)



class RedirectTest(unittest.TestCase):
    def test_a_redirect_is_refused_and_the_token_goes_nowhere_else(self) -> None:
        seen: list[dict] = []

        class Target(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                seen.append(dict(self.headers))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *args: object) -> None:
                pass

        target = QuietServer(("127.0.0.1", 0), Target)
        threading.Thread(target=target.serve_forever, daemon=True).start()

        class Redirector(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{target.server_port}/v1/models")
                self.end_headers()

            def log_message(self, *args: object) -> None:
                pass

        front = QuietServer(("127.0.0.1", 0), Redirector)
        threading.Thread(target=front.serve_forever, daemon=True).start()
        try:
            gw = Gateway(f"http://127.0.0.1:{front.server_port}", "gw_SECRET")
            with self.assertRaises(GatewayError) as cm:
                gw.models()
            self.assertEqual(cm.exception.code, "redirect")
            self.assertNotIn("gw_SECRET", str(cm.exception))
            self.assertEqual(seen, [])
        finally:
            front.shutdown()
            target.shutdown()

if __name__ == "__main__":
    unittest.main()
