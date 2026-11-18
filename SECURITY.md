# Security policy

## Report a problem

Do not open a public issue or pull request for a security problem.

Open a **private security advisory** on this project's GitHub repository: go to the repository, choose **Security**, then **Report a vulnerability**. Say what you found, how to reproduce it, which version or commit, and what an attacker could do. Do not put a real provider key, a real token, or real customer data in the report. Use the fake provider and made-up values.

You get a first answer within 7 days. We say when a fix is ready and agree a date before details are made public. This is a small project with no paid support, so the time a fix takes depends on the problem.

## What is in scope

Problems in the code and files of this repository, in a build you made from the current main branch or the latest release:

- A way to read a provider key, a gateway token, a session, a sign-in code, or the master key that the docs say is not possible.
- A way to sign in, make a token, or use a token without the permission the docs describe. This includes use of a token of a user who is turned off, and a way around role checks, the CSRF check, or the single sign-on checks.
- A way to spend through the gateway beyond a cap, a rule, or a scope that should have stopped it, other than the limits listed below.
- A way to make the gateway send a call to a model, provider, or address the admin did not choose.
- A way to write a secret into a log row, a response, an error message, or the server log.
- A flaw in how stored secrets are encrypted, wrapped, or bound to their rows.
- A flaw in the Docker image or the deploy files in `deploy/` that exposes a secret or a port the guide says is closed.

## What is not in scope

These are known, and written down in [docs/security.md](docs/security.md), [docs/rules.md](docs/rules.md), [docs/budgets-and-alerts.md](docs/budgets-and-alerts.md), and [DECISIONS.md](DECISIONS.md):

- Caps and alerts count recorded spend only. They miss calls in flight, failed attempts that may have been billed, and streams that failed or were left.
- The rule block checks the request text only and has listed gaps (tools, images, long prompts, slow patterns, judge errors).
- With no email sender set up, sign-in codes are printed to the server log, so a person who can read the log can sign in. Set up email or single sign-on.
- A person who holds a gateway token can spend money up to its scope and caps. That is its purpose.
- Local agent usage is reported by each machine and can be wrong.
- Anyone can lock a user's email sign-in for 10 minutes with five wrong codes, and there is no per-IP rate limit.
- A provider's own bug or data policy. Prompts and answers go to the provider you choose.
- Problems in a host or a service the gateway runs on (Railway, Vercel, a cloud account), unless the repository's own files cause them.
- A finding that needs a real key, a person's laptop, or access to the database and the master key together. Whoever holds both can read every provider key.
- Findings from automated scanners with no way to use them.

If you are not sure, report it. We would rather read a report that turns out to be out of scope.

## Keep your own install safe

- Keep `GW_MASTER_KEY` apart from the database, and keep a copy of it.
- Give each caller its own token, with short lifetimes and caps. Revoke a token when a person leaves.
- Set up email or single sign-on before you let people read the server log.
- Set a spending limit at each provider.
