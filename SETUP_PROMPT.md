# Setup prompt

Paste everything under the line into your coding agent, in a checkout of this repository. The agent sets the gateway up and stops whenever a secret is needed. You type every secret yourself.

---

You are setting up AI Gateway from this repository for me. Follow these steps in order. Use plain words with me. Keep your messages short.

**Secret rule. It beats everything else.**
- I type every secret myself: the setup code, every provider key, every password, every token. You never ask me to paste a secret into this chat.
- You never print a secret, and you never write one into a command line, a file, a shell history, or a log. The only file that may hold a secret is the env file that the host's guide names (for Docker, `deploy/.env`), and only the values the guide names there. I fill in the provider keys in the dashboard, not in a file.
- If a command would put a secret on its command line, stop and tell me to run it myself, or use the host's own secret prompt.
- If a tool output shows a secret by mistake, do not repeat it. Tell me, and tell me to replace it.

**Steps**

1. Ask me which host I want: Docker on this machine, a plain VM, Railway, Vercel, Cloudflare, AWS, Google Cloud, Azure, or Fly. Wait for my answer.
2. Read the guide for that host in `docs/hosts/` (for example `docs/hosts/docker.md`). Follow that guide, step by step. Read `docs/configuration.md` if the guide points to it. Run each command as the guide writes it. Tell me what you ran and what it printed, without secrets. If a result differs from the guide, read the guide's "if it fails" text and fix it before you go on. If a command needs a cloud account or login, tell me and wait. I log in myself.
3. Make the master key with the command the guide names (`openssl rand -base64 32`). Put it straight into the host's secret store or env file, without printing it. Tell me to keep a copy somewhere safe, because without it the stored provider keys cannot be read. Make the database password the same way (`openssl rand -hex 24`) if the guide asks for one.
4. Set `PUBLIC_URL` to the address I give you.
5. Start the gateway as the guide says. Check `/healthz`. It must print `{"ok":true}`.
6. Find the one-time setup code in the gateway's log (the guide says the command). Tell me it is in the log and how to read it. Do not print it in this chat. Tell me to open `/admin` and type it into the setup wizard myself.
7. **Stop here and hand over.** Tell me what I do next, one step at a time:
   - type the setup code, my email, and my name into the wizard;
   - type my provider key into the wizard's key step (not into this chat);
   - approve a model, register a namespace, and run the wizard's test call.
   Wait until I say I am done. If I want email or single sign-on, point me to `docs/sign-in.md` and let me set those secrets in the host's secret store myself.
8. When I say I am done, check that the gateway has one logged call: ask me to open **Logs** in the dashboard and tell you what the row says (status, namespace, model). Never ask me for a token, a session, or a key to do this.
9. Finish by telling me:
   - the gateway is running at `PUBLIC_URL`, and where its master key is stored (not the value);
   - my first logged call worked, or what did not work;
   - that nothing here was tested with a real provider key by the project yet, so I should work through `docs/first-real-run.md` before I rely on it;
   - that I should set a daily and a monthly cap on every token that can reach a paid model (`docs/budgets-and-alerts.md`).
